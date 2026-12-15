/*
 * Licensed to the Apache Software Foundation (ASF) under one
 * or more contributor license agreements.  See the NOTICE file
 * distributed with this work for additional information
 * regarding copyright ownership.  The ASF licenses this file
 * to you under the Apache License, Version 2.0 (the
 * "License"); you may not use this file except in compliance
 * with the License.  You may obtain a copy of the License at
 *
 *   http://www.apache.org/licenses/LICENSE-2.0
 *
 * Unless required by applicable law or agreed to in writing,
 * software distributed under the License is distributed on an
 * "AS IS" BASIS, WITHOUT WARRANTIES OR CONDITIONS OF ANY
 * KIND, either express or implied.  See the License for the
 * specific language governing permissions and limitations
 * under the License.
 */

package org.apache.texera.service.util

import io.fabric8.kubernetes.api.model._
import io.fabric8.kubernetes.api.model.metrics.v1beta1.PodMetrics
import io.fabric8.kubernetes.api.model.networking.v1.{NetworkPolicy, NetworkPolicyBuilder}
import io.fabric8.kubernetes.client.KubernetesClientBuilder
import org.apache.texera.common.config.{
  EnvironmentalVariable,
  EnvironmentsConfig,
  FileSpaceConfig,
  KubernetesConfig,
  PekkoConfig
}
import org.apache.texera.filespace.{FileSpace, UnitMount}

import scala.collection.mutable.ArrayBuffer
import scala.jdk.CollectionConverters._
import scala.util.{Failure, Success, Try}

/**
  * Thin wrapper over the fabric8 Kubernetes client. The production singleton is the companion
  * object below, bound to a real in-cluster client. The fabric8 client is a constructor
  * parameter (not a mutable global) so tests can construct an instance backed by a stubbed
  * client and exercise the passthrough wrappers without a live cluster.
  */
class KubernetesClient(
    client: io.fabric8.kubernetes.client.KubernetesClient,
    // A constructor parameter rather than a direct KubernetesConfig read, so the spec can
    // build a pod both ways: the mount contract below is security- and scheduling-sensitive
    // and needs asserting on, but the default must stay the PodSecurity-safe one.
    mountingEnabled: Boolean = KubernetesConfig.mounterEnabled,
    // By-name: only a deployment that opted into mounting has to supply these.
    accessControlServiceUrl: => String =
      MountingEnv.required(EnvironmentalVariable.ENV_ACCESS_CONTROL_SERVICE_URL),
    podMountRoot: => String = MountingEnv.required(EnvironmentalVariable.ENV_MOUNT_IN_POD_ROOT),
    // How a unit's folders of the file space reach its pods; None where the deployment has no
    // file space, and a unit is given no folder. A constructor parameter for the same reason
    // as mountingEnabled: the spec builds a pod each way.
    mountProvider: Option[MountProvider] = MountProvider.forThisDeployment
) {

  private val namespace: String = KubernetesConfig.computeUnitPoolNamespace
  private val podNamePrefix = KubernetesConfig.computeUnitPodNamePrefix

  // The unit's own container. A pod can carry others, such as a Linkerd proxy sidecar, so
  // usage and limits are read from this one by name.
  val ComputeUnitContainerName: String = "computing-unit-master"

  // The label `type` of a unit's master, which the units' headless service selects, and of its
  // workers, which it does not: a worker is reached at its pod's address.
  val MasterType: String = "computing-unit"
  val WorkerType: String = "computing-unit-worker"

  /** Where unit `cuid`'s master is in the cluster's DNS: its pod, through the units' service. */
  def generatePodHost(cuid: Int): String =
    s"${generatePodName(cuid)}.${KubernetesConfig.computeUnitServiceName}.$namespace.svc.cluster.local"

  def generatePodURI(cuid: Int): String =
    s"${generatePodHost(cuid)}:${KubernetesConfig.computeUnitPortNumber}"

  def generatePodName(cuid: Int): String = s"$podNamePrefix-$cuid"

  /** The pod of worker node `index` of unit `cuid`, counted from 1. */
  def generateWorkerPodName(cuid: Int, index: Int): String =
    s"${generatePodName(cuid)}-worker-$index"

  /** The network policy that lets the pods of unit `cuid` reach one another. */
  def generateNodePolicyName(cuid: Int): String = s"${generatePodName(cuid)}-nodes"

  /** The roles a node of a unit has in its cluster: its own, and "gpu" when it has GPUs. */
  def nodeRoles(role: String, gpuLimit: String): String =
    if (gpuLimit != "0") s"$role,gpu" else role

  def podExists(cuid: Int): Boolean = {
    getPodByName(generatePodName(cuid)).isDefined
  }

  def getPodByName(podName: String): Option[Pod] = {
    Option(client.pods().inNamespace(namespace).withName(podName).get())
  }

  /**
    * Status snapshot of every pod in the namespace, keyed by pod name, in one call — so a bulk
    * listing avoids a per-unit lookup. Unfiltered so callers can test a unit's presence by its
    * pod-name key; a pod with no status yet maps to an empty snapshot but still appears.
    */
  def getAllPodStatusSnapshots: Map[String, PodStatusSnapshot] =
    snapshotsByPodName(client.pods().inNamespace(namespace).list().getItems.asScala)

  /** Pure fabric8 -> map transform; the per-pod extraction is [[PodStatusSnapshot.fromPod]]. */
  private[util] def snapshotsByPodName(pods: Iterable[Pod]): Map[String, PodStatusSnapshot] =
    pods
      .map(pod => pod.getMetadata.getName -> PodStatusSnapshot.fromPod(pod))
      .toMap

  // The computing unit container's resource usage as a metric -> value map.
  private def containerUsage(podMetrics: PodMetrics): Map[String, String] =
    podMetrics.getContainers.asScala
      .find(_.getName == ComputeUnitContainerName)
      .map(_.getUsage.asScala.map { case (metric, value) => metric -> value.toString }.toMap)
      .getOrElse(Map.empty)

  /** Pure fabric8 -> map transform over the raw per-pod metrics items. */
  private[util] def metricsByPodName(
      items: Iterable[PodMetrics]
  ): Map[String, Map[String, String]] =
    items.map(podMetrics => podMetrics.getMetadata.getName -> containerUsage(podMetrics)).toMap

  // One namespace-wide metrics call, returning the raw per-pod items.
  private def fetchPodMetricsItems(): Iterable[PodMetrics] =
    client.top().pods().metrics(namespace).getItems.asScala

  /**
    * CPU/memory of every pod in the namespace, keyed by pod name, in one call — the bulk
    * counterpart to the single-unit lookup.
    */
  def getAllPodMetrics: Map[String, Map[String, String]] =
    metricsByPodName(fetchPodMetricsItems())

  /**
    * Needs the chart's cluster-capacity ClusterRole, since nodes and every namespace's pods are
    * cluster-scoped. The API server drops finished pods so they are not shipped, and
    * `ClusterCapacity` skips them too.
    */
  def getClusterCapacity: ClusterCapacity =
    ClusterCapacity.fromNodesAndPods(
      client.nodes().list().getItems.asScala,
      client
        .pods()
        .inAnyNamespace()
        .withoutField("status.phase", "Succeeded")
        .withoutField("status.phase", "Failed")
        .list()
        .getItems
        .asScala,
      KubernetesConfig.gpuResourceKey
    )

  def getPodMetrics(cuid: Int): Map[String, String] = {
    val targetPodName = generatePodName(cuid)
    fetchPodMetricsItems()
      .collectFirst {
        case podMetrics if podMetrics.getMetadata.getName == targetPodName =>
          containerUsage(podMetrics)
      }
      .getOrElse(Map.empty[String, String])
  }

  def getPodLimits(cuid: Int): Map[String, String] = {
    getPodByName(generatePodName(cuid))
      .flatMap { pod =>
        pod.getSpec.getContainers.asScala.find(_.getName == ComputeUnitContainerName).map {
          container =>
            val limitsMap = container.getResources.getLimits.asScala.map {
              case (key, value) => key -> value.toString
            }.toMap

            limitsMap
        }
      }
      .getOrElse(Map.empty[String, String])
  }

  /**
    * Starts the master of unit `cuid`: the pod that runs its engine's coordinator and its web
    * server, reached through the units' headless service.
    *
    * @param curatedImage a curated image to run instead of the deployment's own
    * @param workerNodes  how many worker nodes the unit has: with any, its master runs its engine
    *                     as the first node of a cluster, at its name in the cluster's DNS, which
    *                     the workers join, and is told how many nodes to wait for as it starts
    */
  def createPod(
      cuid: Int,
      cpuLimit: String,
      memoryLimit: String,
      gpuLimit: String,
      envVars: Map[String, Any],
      shmSize: Option[String] = None,
      curatedImage: Option[String] = None,
      workerNodes: Int = 0
  ): Pod = {
    val podName = generatePodName(cuid)
    if (getPodByName(podName).isDefined) {
      throw new Exception(s"Pod with cuid $cuid already exists")
    }
    val withWorkers = workerNodes > 0
    val nodeEnv =
      if (!withWorkers) Nil
      else
        List(
          plainEnv(EnvironmentalVariable.ENV_UNIT_NODE_HOST, generatePodHost(cuid)),
          plainEnv(EnvironmentalVariable.ENV_UNIT_NODE_ROLES, nodeRoles("master", gpuLimit)),
          plainEnv(EnvironmentalVariable.ENV_UNIT_NODE_COUNT, (workerNodes + 1).toString)
        )
    val pod = unitPod(
      cuid,
      podName,
      MasterType,
      "master",
      cpuLimit,
      memoryLimit,
      gpuLimit,
      envVars,
      nodeEnv,
      shmSize,
      curatedImage,
      args = if (withWorkers) Seq("bin/computing-unit-master", "--cluster", "true") else Nil,
      master = true
    )
    client.resource(pod).inNamespace(namespace).create()
  }

  /**
    * Starts worker node `index` of unit `cuid`: a pod of the master's image whose engine joins the
    * master's cluster and runs workers of the operators, at the pod's own address.
    */
  def createWorkerPod(
      cuid: Int,
      index: Int,
      cpuLimit: String,
      memoryLimit: String,
      gpuLimit: String,
      envVars: Map[String, Any],
      shmSize: Option[String] = None,
      curatedImage: Option[String] = None
  ): Pod = {
    val nodeEnv = List(
      new EnvVarBuilder()
        .withName(EnvironmentalVariable.ENV_UNIT_NODE_HOST)
        .withNewValueFrom()
        .withNewFieldRef()
        .withFieldPath("status.podIP")
        .endFieldRef()
        .endValueFrom()
        .build(),
      plainEnv(EnvironmentalVariable.ENV_UNIT_NODE_ROLES, nodeRoles("worker", gpuLimit))
    )
    val pod = unitPod(
      cuid,
      generateWorkerPodName(cuid, index),
      WorkerType,
      "worker",
      cpuLimit,
      memoryLimit,
      gpuLimit,
      envVars,
      nodeEnv,
      shmSize,
      curatedImage,
      args = Seq("bin/computing-unit-worker", "--serverAddr", generatePodHost(cuid)),
      master = false
    )
    client.resource(pod).inNamespace(namespace).create()
  }

  /**
    * Lets the pods of unit `cuid` reach one another, on any port: its master and its workers. The
    * units' own policy (`workflow-computing-units-network-policy.yaml`) lets nothing else reach a
    * unit but the gateway, the Dashboard service and the agent service, so the pods of one unit
    * reach no other unit's. Any port, as a mesh's proxy takes a connection on a port of its own.
    */
  def createNodePolicy(cuid: Int): NetworkPolicy = {
    val unitPods = new LabelSelectorBuilder().addToMatchLabels("cuid", cuid.toString).build()
    val policy = new NetworkPolicyBuilder()
      .withNewMetadata()
      .withName(generateNodePolicyName(cuid))
      .withNamespace(namespace)
      .addToLabels("cuid", cuid.toString)
      .endMetadata()
      .withNewSpec()
      .withPodSelector(unitPods)
      .withPolicyTypes("Ingress")
      .addNewIngress()
      .addNewFrom()
      .withPodSelector(unitPods)
      .endFrom()
      .endIngress()
      .endSpec()
      .build()
    client.network().v1().networkPolicies().inNamespace(namespace).resource(policy).create()
  }

  /** The phase of each pod of unit `cuid`, its master's and its workers', by the pod's name. */
  def getUnitPodPhases(cuid: Int): Map[String, String] =
    client
      .pods()
      .inNamespace(namespace)
      .withLabel("cuid", cuid.toString)
      .list()
      .getItems
      .asScala
      .map(pod =>
        pod.getMetadata.getName ->
          Option(pod.getStatus).flatMap(status => Option(status.getPhase)).getOrElse("Pending")
      )
      .toMap

  /**
    * Deletes unit `cuid` from the cluster: its master's pod, its workers', its network policy,
    * and what its folders of the file space were mounted through. Each pod goes by its name: the
    * unit manager's Role may delete a pod, but not every pod that labels select at once
    * (deletecollection). What can be deleted is, even when something before it could not be; the
    * first failure is thrown then. Deleting what is not there does nothing, so a unit is deleted
    * again without harm.
    */
  def deleteUnit(cuid: Int): Unit = {
    val pods = client.pods().inNamespace(namespace)
    val failures = ArrayBuffer.empty[Throwable]
    def attempt(delete: => Any): Unit = Try(delete).failed.foreach(failures += _)

    attempt(pods.withName(generatePodName(cuid)).delete())
    Try(
      pods.withLabel("type", WorkerType).withLabel("cuid", cuid.toString).list().getItems.asScala
    ) match {
      case Success(workers) =>
        workers.foreach(worker => attempt(pods.withName(worker.getMetadata.getName).delete()))
      case Failure(failure) => failures += failure
    }
    attempt(
      client
        .network()
        .v1()
        .networkPolicies()
        .inNamespace(namespace)
        .withName(generateNodePolicyName(cuid))
        .delete()
    )
    attempt(mountProvider.foreach(_.unmount(cuid)))
    failures.headOption.foreach(failure => throw failure)
  }

  /**
    * The folders of the file space that every machine of unit `cuid` has, each read-only: the
    * builds of environments, which are its Python, where they were built; and the unit's own
    * folder, where it is given the files of datasets and of models, and which is made before
    * its pods are.
    */
  private def unitMounts(cuid: Int): Seq[UnitMount] =
    Seq(
      UnitMount(FileSpace.Environments, EnvironmentsConfig.root),
      UnitMount(s"${FileSpace.Mounts}/$cuid", s"${FileSpaceConfig.unitsMounts}/$cuid")
    )

  private def plainEnv(name: String, value: String): EnvVar =
    new EnvVarBuilder().withName(name).withValue(value).build()

  /**
    * A pod of unit `cuid`, its master's or a worker's.
    *
    * @param nodeEnv what the node is told of its place in the unit's cluster
    * @param args    the command it runs instead of the image's own, when not empty
    * @param master  whether it is the master: the one the units' service reaches, and the one
    *                that receives the unit's mounts
    */
  private def unitPod(
      cuid: Int,
      podName: String,
      podType: String,
      role: String,
      cpuLimit: String,
      memoryLimit: String,
      gpuLimit: String,
      envVars: Map[String, Any],
      nodeEnv: List[EnvVar],
      shmSize: Option[String],
      curatedImage: Option[String],
      args: Seq[String],
      master: Boolean
  ): Pod = {
    val baseEnv = envVars.map {
      case (key, value) =>
        new EnvVarBuilder().withName(key).withValue(value.toString).build()
    }.toList

    // Which CU this is, where its propagated mounts show up, and who to ask for one. The
    // pod is deliberately not given the mounter's address: only an authenticated platform
    // caller may request a mount, so the address would be of no use to code running here
    // except to probe the node's privileged mounter. The master's only: a mount is made on the
    // machine of the pod that asks for it.
    val mounted = mountingEnabled && master
    lazy val inPodMountRoot = podMountRoot
    val mounterEnv =
      if (!mounted) Nil
      else
        List(
          new EnvVarBuilder()
            .withName(EnvironmentalVariable.ENV_CU_ID)
            .withValue(cuid.toString)
            .build(),
          new EnvVarBuilder()
            .withName(EnvironmentalVariable.ENV_MOUNT_IN_POD_ROOT)
            .withValue(inPodMountRoot)
            .build(),
          new EnvVarBuilder()
            .withName(EnvironmentalVariable.ENV_ACCESS_CONTROL_SERVICE_URL)
            .withValue(accessControlServiceUrl)
            .build()
        )

    val envList = (baseEnv ++ nodeEnv ++ mounterEnv).asJava

    // Setup the resource requirements. No disk of its own: the builds of environments are
    // mounted from the file space (below), not fetched to the pod.
    val resourceBuilder = new ResourceRequirementsBuilder()
      .addToLimits("cpu", new Quantity(cpuLimit))
      .addToLimits("memory", new Quantity(memoryLimit))

    // Only add GPU resources if the requested amount is greater than 0
    if (gpuLimit != "0") {
      // Use the configured GPU resource key directly
      resourceBuilder.addToLimits(KubernetesConfig.gpuResourceKey, new Quantity(gpuLimit))
    }

    // Build the pod with metadata
    val podBuilder = new PodBuilder()
      .withNewMetadata()
      .withName(podName)
      .withNamespace(namespace)
      .addToLabels("type", podType)
      .addToLabels("cuid", cuid.toString)
      .addToLabels("name", podName)
      .addToLabels("role", role)
      .addToLabels("gpu", (gpuLimit != "0").toString)

    // Start building the pod spec
    val specBuilder = podBuilder
      .endMetadata()
      .withNewSpec()

    val runtimeClassOpt: Option[String] = if (gpuLimit != "0") {
      sys.env.get("KUBERNETES_COMPUTING_UNIT_RUNTIME_CLASS_GPU").filter(_.nonEmpty)
    } else {
      sys.env.get("KUBERNETES_COMPUTING_UNIT_RUNTIME_CLASS_CPU").filter(_.nonEmpty)
    }

    runtimeClassOpt.foreach { runtimeClass =>
      specBuilder.withRuntimeClassName(runtimeClass)
    }

    val containerBuilder = specBuilder
      .addNewContainer()
      .withName(ComputeUnitContainerName)
      .withImage(curatedImage.getOrElse(KubernetesConfig.computeUnitImageName))
      .withImagePullPolicy(KubernetesConfig.computingUnitImagePullPolicy)
      .addNewPort()
      .withContainerPort(KubernetesConfig.computeUnitPortNumber)
      .endPort()
      .withEnv(envList)
      .withResources(resourceBuilder.build())

    // The image's entrypoint runs these in place of its command.
    if (args.nonEmpty) {
      containerBuilder
        .withArgs(args.asJava)
        .addNewPort()
        .withContainerPort(PekkoConfig.ClusterPort)
        .endPort()
    }

    // A curated image was supplied by an administrator and reviewed by nobody, so a unit
    // started from one is pinned to a non-root user with no way to regain privilege.
    //
    // Curated images only. The deployment's own image is its operator's choice, and one
    // that has replaced it with an image needing root would break on upgrade.
    if (curatedImage.isDefined && KubernetesConfig.computingUnitRunAsNonRoot) {
      containerBuilder
        .withNewSecurityContext()
        .withRunAsNonRoot(true)
        .withRunAsUser(KubernetesConfig.computingUnitRunAsUser)
        .withAllowPrivilegeEscalation(false)
        .withNewCapabilities()
        .withDrop("ALL")
        .endCapabilities()
        .endSecurityContext()
    }

    // The FUSE mount is performed by the per-node texera-mounter (privileged), not here,
    // so this pod stays UNPRIVILEGED. It only *receives* the mount via HostToContainer
    // propagation from a host directory scoped to this CU id (see the hostPath volume below).
    if (mounted) {
      containerBuilder
        .addNewVolumeMount()
        .withName("texera-mounts")
        .withMountPath(inPodMountRoot)
        .withMountPropagation("HostToContainer")
        .endVolumeMount()
    }

    // Its folders of the file space, as the deployment's storage is mounted: the pod of every
    // node of the unit has them, so a worker of an operator runs on any of them.
    val storage =
      mountProvider.fold(UnitStorage.Empty)(provider => provider.mount(cuid, unitMounts(cuid)))
    storage.mounts.foreach(mount => containerBuilder.addToVolumeMounts(mount))

    // If shmSize requested, mount /dev/shm
    shmSize.foreach { _ =>
      containerBuilder
        .addNewVolumeMount()
        .withName("dshm")
        .withMountPath("/dev/shm")
        .endVolumeMount()
    }

    containerBuilder.endContainer()

    storage.volumes.foreach(volume => specBuilder.addToVolumes(volume))

    // Add tmpfs volume if needed
    shmSize.foreach { size =>
      specBuilder
        .addNewVolume()
        .withName("dshm")
        .withEmptyDir(
          new EmptyDirVolumeSourceBuilder()
            .withMedium("Memory")
            .withSizeLimit(new Quantity(size))
            .build()
        )
        .endVolume()
    }

    // Per-CU host directory the mounter mounts into (DirectoryOrCreate so it exists
    // before the mounter mounts). Scoped by cuid so a CU can only ever see its own mounts.
    // Guarded because `baseline` and `restricted` forbid hostPath: on a cluster enforcing
    // either on the pool namespace, an unconditional one makes every CU pod unschedulable.
    if (mounted) {
      specBuilder
        .addNewVolume()
        .withName("texera-mounts")
        .withNewHostPath()
        .withPath(s"${KubernetesConfig.mounterHostRoot}/$cuid")
        .withType("DirectoryOrCreate")
        .endHostPath()
        .endVolume()
    }

    // The master is reached through the units' headless service at its pod's name.
    if (master) {
      specBuilder
        .withHostname(podName)
        .withSubdomain(KubernetesConfig.computeUnitServiceName)
    }

    specBuilder.endSpec().build()
  }
}

/** Production singleton bound to a real in-cluster fabric8 client. */
object KubernetesClient
    extends KubernetesClient(
      new KubernetesClientBuilder().build(),
      // Passed explicitly: a companion object extending its companion class may not rely on
      // the class's default constructor arguments.
      KubernetesConfig.mounterEnabled,
      MountingEnv.required(EnvironmentalVariable.ENV_ACCESS_CONTROL_SERVICE_URL),
      MountingEnv.required(EnvironmentalVariable.ENV_MOUNT_IN_POD_ROOT),
      MountProvider.forThisDeployment
    )

private object MountingEnv {

  /** Passed straight through to the pod, so the chart is the only place these are written. */
  def required(variable: String): String =
    EnvironmentalVariable
      .get(variable)
      .getOrElse(
        throw new IllegalStateException(s"Mounting is enabled but $variable is unset.")
      )
}
