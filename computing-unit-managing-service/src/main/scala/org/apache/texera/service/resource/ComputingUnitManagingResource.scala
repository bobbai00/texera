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

package org.apache.texera.service.resource

import io.dropwizard.auth.Auth
import io.fabric8.kubernetes.api.model.Quantity
import io.fabric8.kubernetes.client.KubernetesClientException
import jakarta.annotation.security.RolesAllowed
import jakarta.ws.rs._
import jakarta.ws.rs.core.{MediaType, Response}
import org.apache.commons.lang3.StringUtils
import org.apache.texera.auth.JwtAuth.jwtClaims
import org.apache.texera.auth.{JwtAuth, SessionUser}
import org.apache.texera.common.config.KubernetesConfig.{
  cpuLimitOptions,
  gpuLimitOptions,
  maxNumOfRunningComputingUnitsPerUser,
  maxNumOfWorkerNodesPerComputingUnit,
  memoryLimitOptions
}
import org.apache.texera.common.config.{
  ComputingUnitConfig,
  EnvironmentalVariable,
  KubernetesConfig,
  StorageConfig
}
import org.apache.texera.dao.SqlServer
import org.apache.texera.dao.SqlServer.withTransaction
import org.apache.texera.dao.jooq.generated.Tables.{
  RESOURCE,
  USER,
  WORKFLOW_COMPUTING_UNIT,
  WORKFLOW_EXECUTIONS
}
import org.apache.texera.dao.jooq.generated.enums.{
  ComputingUnitNodeRoleEnum,
  PrivilegeEnum,
  UserRoleEnum,
  WorkflowComputingUnitTerminationReasonEnum,
  WorkflowComputingUnitTypeEnum
}
import org.apache.texera.dao.jooq.generated.tables.daos.UserDao
import org.apache.texera.dao.jooq.generated.tables.pojos.User
import org.apache.texera.filespace.UnitFolders
import org.apache.texera.resource.ResourceAccess.Reached
import org.apache.texera.resource.{
  AccessLevel,
  ComputingUnitEntry,
  ComputingUnitNodeEntry,
  ComputingUnitNodes,
  ComputingUnits,
  Resources
}
import org.apache.texera.service.resource.ComputingUnitManagingResource._
import org.apache.texera.service.util.{
  ComputingUnitEmailNotifier,
  ComputingUnitHelpers,
  ComputingUnitManagingServiceException,
  InsufficientComputingUnitQuota,
  InternalError,
  KubernetesClient
}
import org.jooq.{Condition, DSLContext, EnumType}
import org.jooq.impl.DSL.{boolOr, exists, field, max, noCondition, selectOne}
import org.slf4j.LoggerFactory
import play.api.libs.json._

import java.sql.Timestamp
import scala.annotation.unused
import scala.jdk.CollectionConverters.CollectionHasAsScala
import scala.util.control.NonFatal

object ComputingUnitManagingResource {
  private[resource] val logger = LoggerFactory.getLogger(classOf[ComputingUnitManagingResource])

  private def context: DSLContext =
    SqlServer
      .getInstance()
      .createDSLContext()

  private[resource] case class IdleComputingUnitCandidate(
      unit: ComputingUnitEntry,
      username: Option[String]
  )

  /**
    * What the idle sweep reads of a unit's executions: their closing records, which the
    * Dashboard service writes. An execution with none is open, and keeps its unit off the
    * sweep: its run may be in flight, whatever state it is in. A closed execution counts as
    * activity when it was created and when it ended, so a unit is not terminated right after
    * a run.
    *
    * Every execution is closed in the end, so none keeps a unit for ever: the Dashboard service
    * closes one whose unit is lost, and one that no unit started in time (apache/texera#8618).
    * Until it does, such an execution is open here too: this service reads no lake, so it cannot
    * tell an execution that waits for its start from one that runs.
    */
  private[resource] def lastComputingUnitActivityTime(
      unit: ComputingUnitEntry,
      latestEndTime: Option[Timestamp],
      latestStartTime: Option[Timestamp]
  ): Timestamp =
    Seq(
      latestEndTime,
      latestStartTime,
      Option(unit.creationTime)
    ).flatten.maxBy(_.getTime)

  private[resource] def shouldTerminateIdleComputingUnit(
      hasActiveExecution: Boolean,
      lastExecutionTime: Timestamp,
      cutoff: Timestamp
  ): Boolean =
    !hasActiveExecution && lastExecutionTime.before(cutoff)

  /**
    * Terminates every Kubernetes computing unit whose last execution activity is older than
    * `idleTimeoutMinutes`, returning the units terminated so the caller can log their owners.
    */
  def terminateIdleKubernetesComputingUnits(
      idleTimeoutMinutes: Long
  ): List[TerminatedComputingUnitInfo] =
    terminateIdleKubernetesComputingUnits(
      idleTimeoutMinutes,
      new Timestamp(System.currentTimeMillis()),
      KubernetesClient
    )

  /**
    * The client is a by-name parameter -- not the global singleton -- so the sweep is unit-testable
    * with a stub and a sweep that terminates nothing never forces the singleton; the public
    * overload binds the production [[KubernetesClient]]. Same seam as
    * [[org.apache.texera.service.util.ComputingUnitHelpers.singleUnitStatus]].
    */
  private[resource] def terminateIdleKubernetesComputingUnits(
      idleTimeoutMinutes: Long,
      now: Timestamp,
      k8s: => KubernetesClient
  ): List[TerminatedComputingUnitInfo] = {
    val cutoff = new Timestamp(now.getTime - idleTimeoutMinutes * 60 * 1000)
    idleKubernetesComputingUnitCandidates(cutoff).flatMap(candidate =>
      terminateIdleKubernetesComputingUnitCandidate(candidate, cutoff, now, k8s)
    )
  }

  private[resource] def idleKubernetesComputingUnitCandidates(
      cutoff: Timestamp
  ): List[IdleComputingUnitCandidate] = {
    // All three questions asked per computing unit -- is any execution still open, when did an
    // execution last end, when did one last start -- are aggregates over the same rows grouped
    // by the same key, so one grouped query answers them for every unit at once. The left joins
    // keep units that have no executions (both max() are NULL) and units whose owner row is
    // gone (name is NULL), matching what a per-unit scan would produce.
    val latestEndTime = max(WORKFLOW_EXECUTIONS.ENDED_AT)
    val latestStartTime = max(WORKFLOW_EXECUTIONS.STARTING_TIME)
    // A unit with no execution is joined to a row of nulls, which is no open execution.
    val hasActiveExecution =
      boolOr(WORKFLOW_EXECUTIONS.EID.isNotNull.and(WORKFLOW_EXECUTIONS.ENDED_AT.isNull))

    withTransaction(context) { ctx =>
      ctx
        .select(ComputingUnits.joined.fields(): _*)
        .select(USER.NAME, latestEndTime, latestStartTime, hasActiveExecution)
        .from(ComputingUnits.joined)
        .leftJoin(WORKFLOW_EXECUTIONS)
        .on(WORKFLOW_EXECUTIONS.CUID.eq(WORKFLOW_COMPUTING_UNIT.CUID))
        .leftJoin(USER)
        .on(USER.UID.eq(RESOURCE.OWNER_UID))
        .where(
          WORKFLOW_COMPUTING_UNIT.TYPE
            .eq(WorkflowComputingUnitTypeEnum.kubernetes)
            .and(WORKFLOW_COMPUTING_UNIT.TERMINATE_TIME.isNull)
        )
        .groupBy(WORKFLOW_COMPUTING_UNIT.CUID, RESOURCE.RID, USER.NAME)
        .fetch()
        .asScala
        .flatMap { record =>
          val unit = ComputingUnits.entryIn(record)
          val lastExecutionTime = lastComputingUnitActivityTime(
            unit,
            Option(record.get(latestEndTime)),
            Option(record.get(latestStartTime))
          )

          val active = Option(record.get(hasActiveExecution)).exists(_.booleanValue())
          if (shouldTerminateIdleComputingUnit(active, lastExecutionTime, cutoff)) {
            Some(
              IdleComputingUnitCandidate(
                unit,
                Option(record.get(USER.NAME)).filter(_.nonEmpty)
              )
            )
          } else {
            None
          }
        }
        .toList
    }
  }

  /**
    * Every execution row that would have kept `cuid` out of the scan's result: one that is
    * open, or one that was created or ended at or after `cutoff`. Re-asserted inside the
    * terminating UPDATE so a run started between the scan and the update takes the unit off the
    * table -- the scan reads every candidate before terminating any of them, so that window is as
    * wide as the whole sweep, not an instant.
    */
  private[resource] def liveExecutionExists(cuid: Integer, cutoff: Timestamp): Condition =
    exists(
      selectOne()
        .from(WORKFLOW_EXECUTIONS)
        .where(
          WORKFLOW_EXECUTIONS.CUID
            .eq(cuid)
            .and(
              WORKFLOW_EXECUTIONS.ENDED_AT.isNull
                .or(WORKFLOW_EXECUTIONS.STARTING_TIME.ge(cutoff))
                .or(WORKFLOW_EXECUTIONS.ENDED_AT.ge(cutoff))
            )
        )
    )

  private[resource] def terminateIdleKubernetesComputingUnitCandidate(
      candidate: IdleComputingUnitCandidate,
      cutoff: Timestamp,
      terminationTime: Timestamp,
      k8s: => KubernetesClient
  ): Option[TerminatedComputingUnitInfo] = {
    val unit = candidate.unit
    val cuid = unit.cuid
    val reason = WorkflowComputingUnitTerminationReasonEnum.GARBAGE_COLLECTED
    try {
      withTransaction(context) { ctx =>
        // Stamp the row first and delete the pod second, within one transaction per unit. The
        // guards the scan applied are repeated in the WHERE clause, so a unit a user terminated
        // or started a run on in the meantime updates zero rows and is left alone. Deleting an
        // absent pod is a no-op and deleting a live one is idempotent, so letting a delete
        // failure roll the stamp back only costs a retry next round -- whereas stamping after a
        // failed delete would leave a live pod behind a row that says terminated.
        val marked = ctx
          .update(WORKFLOW_COMPUTING_UNIT)
          .set(WORKFLOW_COMPUTING_UNIT.TERMINATE_TIME, terminationTime)
          .set(WORKFLOW_COMPUTING_UNIT.TERMINATION_REASON, reason)
          .where(
            WORKFLOW_COMPUTING_UNIT.CUID
              .eq(cuid)
              .and(WORKFLOW_COMPUTING_UNIT.TERMINATE_TIME.isNull)
              .and(WORKFLOW_COMPUTING_UNIT.TYPE.eq(WorkflowComputingUnitTypeEnum.kubernetes))
              .andNot(liveExecutionExists(cuid, cutoff))
          )
          .execute() == 1

        if (!marked) {
          None
        } else {
          ComputingUnitNodes.release(ctx, Seq(cuid), terminationTime)
          k8s.deleteUnit(cuid)
          Some(
            TerminatedComputingUnitInfo(
              cuid = cuid,
              name = unit.name,
              uid = unit.uid,
              username = candidate.username,
              reason = reason
            )
          )
        }
      }
    } catch {
      case NonFatal(t) =>
        logger.warn(s"Failed to terminate idle Kubernetes computing unit cuid=$cuid", t)
        None
    }
  }

  private def icebergEnvironmentVariables: Map[String, Any] = {
    val base = Map[String, Any](
      EnvironmentalVariable.ENV_ICEBERG_CATALOG_TYPE -> StorageConfig.icebergCatalogType
    )
    StorageConfig.icebergCatalogType match {
      case "rest" =>
        base ++ Map(
          EnvironmentalVariable.ENV_ICEBERG_CATALOG_REST_URI -> StorageConfig.icebergRESTCatalogUri,
          EnvironmentalVariable.ENV_ICEBERG_CATALOG_REST_WAREHOUSE_NAME -> StorageConfig.icebergRESTCatalogWarehouseName
        )
      case "postgres" =>
        base ++ Map(
          EnvironmentalVariable.ENV_ICEBERG_CATALOG_POSTGRES_URI_WITHOUT_SCHEME -> StorageConfig.icebergPostgresCatalogUriWithoutScheme,
          EnvironmentalVariable.ENV_ICEBERG_CATALOG_POSTGRES_USERNAME -> StorageConfig.icebergPostgresCatalogUsername,
          EnvironmentalVariable.ENV_ICEBERG_CATALOG_POSTGRES_PASSWORD -> StorageConfig.icebergPostgresCatalogPassword
        )
      case _ => base
    }
  }

  // Required: the endpoint defaults to localhost:9092 (pytexera's DatasetFileDocument), which
  // does not suit a real deployment. Forwarded raw: the endpoint is trimmed by its own reader.
  // The file service's upload endpoint is not among them: results are exported by the
  // Dashboard service, and nothing on a unit reads it. Nor is the secret tokens are signed
  // with (AUTH_JWT_SECRET): a unit verifies no token, and runs its users' code, which reads
  // whatever the unit is given.
  private val requiredComputingUnitEnvNames: Seq[String] = Seq(
    EnvironmentalVariable.ENV_FILE_SERVICE_GET_DATASET_PRESIGNED_URL_ENDPOINT
  )

  // Overrides, forwarded only when set: each has a default in the unit's own configuration
  // (application.conf, storage.conf, environments.conf, file-space.conf), so its absence is
  // not an error. One must agree with this service: a unit looks for its folder of the file
  // space where this service has its pods mount it (KubernetesClient.unitMounts), so a
  // deployment that moves it moves it for both.
  // USER_SYS_ENABLED and SCHEDULE_GENERATOR_ENABLE_COST_BASED_SCHEDULE_GENERATOR are absent
  // from both lists -- their conf keys went away with #3831 and #3542, so nothing reads them.
  // TODO: use AmberConfig here; it is only accessible in workflow-executing-service
  private val optionalComputingUnitEnvNames: Seq[String] = Seq(
    EnvironmentalVariable.ENV_MAX_WORKFLOW_WEBSOCKET_REQUEST_PAYLOAD_SIZE_KB,
    EnvironmentalVariable.ENV_WEB_SERVER_WORKFLOW_STATE_CLEANUP_IN_SECONDS,
    EnvironmentalVariable.ENV_FILE_SPACE_UNITS_MOUNTS,
    EnvironmentalVariable.ENV_FILE_SPACE_UNITS_WAIT_SECONDS,
    EnvironmentalVariable.ENV_ENVIRONMENTS_UNIT_WAIT_MINUTES,
    EnvironmentalVariable.ENV_ICEBERG_CATALOG_REST_CONNECTION_TIMEOUT_MS,
    EnvironmentalVariable.ENV_ICEBERG_CATALOG_REST_SOCKET_TIMEOUT_MS,
    EnvironmentalVariable.ENV_ICEBERG_TABLE_COMMIT_INTERVAL_MS
  )

  /**
    * Returns the variables, or fails with a 503 listing every one that is unset or blank.
    *
    * A WebApplicationException so the message survives: dropwizard replaces a plain 500's
    * with generic text. 503 because the deployment is not ready, not the request wrong.
    */
  private[resource] def requiredComputingUnitEnv(
      lookup: String => Option[String]
  ): Map[String, String] = {
    // Blank counts as missing: the chart renders every value as "{{ .value }}", so an unset
    // one arrives as "" rather than absent.
    val looked =
      requiredComputingUnitEnvNames.map(name => name -> lookup(name).filter(_.trim.nonEmpty))
    val missing = looked.collect { case (name, None) => name }
    if (missing.nonEmpty) {
      throw new ServiceUnavailableException(
        "This deployment cannot create a computing unit. Unset or blank environment " +
          s"variable(s): ${missing.mkString(", ")}."
      )
    }
    looked.collect { case (name, Some(value)) => name -> value }.toMap
  }

  /**
    * The overrides that are set, trimmed. A blank one is dropped rather than forwarded, and
    * a padded one is trimmed, because HOCON reads " 1024" as a string and refuses it as an
    * int -- the unit then dies at startup naming nothing.
    */
  private[resource] def optionalComputingUnitEnv(
      lookup: String => Option[String]
  ): Map[String, String] =
    optionalComputingUnitEnvNames.flatMap { name =>
      lookup(name).map(_.trim).filter(_.nonEmpty).map(name -> _)
    }.toMap

  // Forwarded to a created unit so it emits to the same collector as the rest of
  // the deployment. service.instance.id is NOT here: it is built per unit below.
  private val observabilityComputingUnitEnvNames: Seq[String] = Seq(
    EnvironmentalVariable.ENV_OTEL_SDK_DISABLED,
    EnvironmentalVariable.ENV_OTEL_EXPORTER_OTLP_ENDPOINT,
    EnvironmentalVariable.ENV_TEXERA_OTEL_ALLOWED_HOSTS,
    EnvironmentalVariable.ENV_OTEL_METRIC_EXPORT_INTERVAL
  )

  /**
    * Observability environment for a created unit. Without this a unit runs with
    * the SDK-disabled default even when the manager has telemetry enabled, so a
    * worker failure leaves no unit logs, metrics, or traces to investigate. The
    * unit inherits the manager's collector endpoint and related settings, but is
    * given its own service.instance.id (service.name stays shared) so units with
    * the same name do not collapse into one metric series; an instance id the
    * manager itself carries is dropped rather than copied. Returns nothing when no
    * collector endpoint is configured, leaving the unit at its default-off state.
    */
  private[resource] def observabilityComputingUnitEnv(
      cuid: Int,
      lookup: String => Option[String],
      // The pod's name for a worker node, whose telemetry is its own.
      instance: Option[String] = None
  ): Map[String, String] = {
    val get = (name: String) => lookup(name).map(_.trim).filter(_.nonEmpty)
    if (get(EnvironmentalVariable.ENV_OTEL_EXPORTER_OTLP_ENDPOINT).isEmpty) {
      Map.empty
    } else {
      val forwarded =
        observabilityComputingUnitEnvNames.flatMap(name => get(name).map(name -> _)).toMap
      val kept = get(EnvironmentalVariable.ENV_OTEL_RESOURCE_ATTRIBUTES)
        .getOrElse("")
        .split(",")
        .map(_.trim)
        .filter(_.nonEmpty)
        .filterNot(_.toLowerCase.startsWith("service.instance.id="))
      val resourceAttrs =
        (kept :+ s"service.instance.id=${instance.getOrElse(s"computing-unit-$cuid")}")
          .mkString(",")
      forwarded + (EnvironmentalVariable.ENV_OTEL_RESOURCE_ATTRIBUTES -> resourceAttrs)
    }
  }

  /**
    * The environment a created computing unit (pod) is given, of this service's own, which
    * `lookup` reads: the lake's catalog and the object store, where a unit keeps everything a
    * run produces and records, and what [[requiredComputingUnitEnv]] and
    * [[optionalComputingUnitEnv]] forward.
    *
    * No login to the Texera database is among them, nor its address: a unit has no database
    * ([[org.apache.texera.web.ComputingUnitMaster.NoDatabase]]). Nor is the storage of datasets
    * and of models: a run reads its files in the unit's folder of the file space, which its
    * pods mount (design/file-space.md).
    */
  private[resource] def computingUnitEnvironment(
      lookup: String => Option[String]
  ): Map[String, Any] =
    icebergEnvironmentVariables ++ Map(
      // The object store, for large binaries, with the unit's own key, which a deployment
      // limits to the large-binaries bucket: a unit reaches the lake's tables only through the
      // catalog.
      EnvironmentalVariable.ENV_S3_ENDPOINT -> StorageConfig.s3Endpoint,
      EnvironmentalVariable.ENV_S3_REGION -> StorageConfig.s3Region,
      EnvironmentalVariable.ENV_S3_AUTH_USERNAME -> StorageConfig.s3UnitUsername,
      EnvironmentalVariable.ENV_S3_AUTH_PASSWORD -> StorageConfig.s3UnitPassword
    ) ++ requiredComputingUnitEnv(lookup) ++ optionalComputingUnitEnv(lookup)

  private lazy val computingUnitEnvironmentVariables: Map[String, Any] =
    computingUnitEnvironment(EnvironmentalVariable.get)

  case class TerminatedComputingUnitInfo(
      cuid: Integer,
      name: String,
      uid: Integer,
      username: Option[String],
      reason: WorkflowComputingUnitTerminationReasonEnum
  )

  case class WorkflowComputingUnitCreationParams(
      name: String,
      unitType: String,
      cpuLimit: String,
      memoryLimit: String,
      gpuLimit: String,
      jvmMemorySize: String,
      shmSize: String,
      uri: Option[String] = None,
      /** A curated image to start this unit from, instead of the deployment's own. */
      iid: Option[Int] = None,
      /**
        * Kubernetes only: the nodes that run beside the master, each a pod of its own that joins
        * the master's cluster and runs workers of the operators. None or empty: the master alone.
        */
      workers: Option[List[WorkerNodeParams]] = None
  )

  /**
    * Worker nodes of one size, of a unit on Kubernetes: `count` of them (one when not given), each
    * with these limits, chosen among the same options as the master's.
    */
  case class WorkerNodeParams(
      cpuLimit: String,
      memoryLimit: String,
      gpuLimit: String,
      jvmMemorySize: String,
      count: Option[Int] = None
  )

  /** A node of a unit, with the phase of its pod now: Running, Pending, Failed, or Gone. */
  case class ComputingUnitNodeStatus(node: ComputingUnitNodeEntry, phase: String)

  /** The pod each worker node a creation asks for is, counted from 1, with its size. */
  private[resource] def workerNodesOf(
      param: WorkflowComputingUnitCreationParams
  ): List[(Int, WorkerNodeParams)] =
    param.workers
      .getOrElse(Nil)
      .flatMap(worker => List.fill(worker.count.getOrElse(1))(worker))
      .zipWithIndex
      .map { case (worker, index) => (index + 1, worker) }

  /**
    * Refuses (403) limits of a node that are not among the deployment's options, or whose engine
    * is given more memory than the node has.
    *
    * @param node how a message names the node: "" for the master, "Worker node 2: " for a worker
    */
  private[resource] def checkNodeLimits(
      node: String,
      cpuLimit: String,
      memoryLimit: String,
      gpuLimit: String,
      jvmMemorySize: String
  ): Unit = {
    if (!cpuLimitOptions.contains(cpuLimit))
      throw new ForbiddenException(
        s"${node}CPU quantity '$cpuLimit' is not allowed. " +
          s"Valid options: ${cpuLimitOptions.mkString(", ")}"
      )
    if (!memoryLimitOptions.contains(memoryLimit))
      throw new ForbiddenException(
        s"${node}Memory quantity '$memoryLimit' is not allowed. " +
          s"Valid options: ${memoryLimitOptions.mkString(", ")}"
      )
    if (!gpuLimitOptions.contains(gpuLimit))
      throw new ForbiddenException(
        s"${node}GPU quantity '$gpuLimit' is not allowed. " +
          s"Valid options: ${gpuLimitOptions.mkString(", ")}"
      )
    // JVM heap ≤ total memory
    val jvmGB = jvmMemorySize.replaceAll("[^0-9]", "").toInt
    val memGB =
      if (memoryLimit.endsWith("Gi")) memoryLimit.replaceAll("[^0-9]", "").toInt
      else if (memoryLimit.endsWith("Mi"))
        memoryLimit.replaceAll("[^0-9]", "").toInt / 1024
      else memoryLimit.replaceAll("[^0-9]", "").toInt

    if (jvmGB > memGB)
      throw new ForbiddenException(
        s"${node}JVM memory size ($jvmMemorySize) cannot exceed the " +
          s"total memory limit ($memoryLimit)."
      )
  }

  case class WorkflowComputingUnitResourceLimit(
      cpuLimit: String,
      memoryLimit: String,
      gpuLimit: String
  )

  case class WorkflowComputingUnitMetrics(
      cpuUsage: String,
      memoryUsage: String
  )

  case class DashboardWorkflowComputingUnit(
      computingUnit: ComputingUnitEntry,
      status: String,
      // User-friendly explanation of a failing/degraded status; serialized as null when there is
      // nothing to explain or the endpoint does not authorize the caller to view it.
      statusReason: Option[String],
      metrics: WorkflowComputingUnitMetrics,
      isOwner: Boolean,
      accessPrivilege: EnumType,
      ownerAvatar: String,
      ownerName: String
  )

  /**
    * @param maxWorkerNodes how many worker nodes a unit of the cluster may have beside its master
    */
  case class ComputingUnitLimitOptionsResponse(
      cpuLimitOptions: List[String],
      memoryLimitOptions: List[String],
      gpuLimitOptions: List[String],
      maxWorkerNodes: Int
  )

  case class ComputingUnitTypesResponse(
      typeOptions: List[String]
  )
}

/**
  * @param unitFolders the folders of computing units in the deployment's file space, where it
  *                    has one (design/file-space.md): a unit's folder is made with the unit
  */
@Produces(Array(MediaType.APPLICATION_JSON))
@Path("/computing-unit")
class ComputingUnitManagingResource(
    notifyOwnerOfAdminTermination: (ComputingUnitEntry, User) => Unit =
      ComputingUnitEmailNotifier.notifyOwnerOfAdminTermination,
    unitFolders: Option[UnitFolders] = None
) {
  private def unitNotFound(cuid: Integer): NotFoundException =
    new NotFoundException(s"Computing unit with cuid=$cuid does not exist.")

  /** The unit `cuid`. An id of another kind names no unit. */
  private def getComputingUnitByCuid(ctx: DSLContext, cuid: Integer): ComputingUnitEntry =
    ComputingUnits.find(ctx, cuid).getOrElse(throw unitNotFound(cuid))

  /** The unit `cuid`, when `uid` owns it: what its metrics and limits are told to. */
  private def ownComputingUnit(ctx: DSLContext, cuid: Integer, uid: Integer): ComputingUnitEntry = {
    val unit = getComputingUnitByCuid(ctx, cuid)
    if (ComputingUnits.levelOf(ctx, cuid, uid) != AccessLevel.Own) {
      throw new BadRequestException("User has no access to the computing unit")
    }
    unit
  }

  private def getSupportedComputingUnitTypes: List[String] = {
    val allTypes = WorkflowComputingUnitTypeEnum.values().map(_.getLiteral).toList
    allTypes.filter {
      case "local"      => ComputingUnitConfig.localComputingUnitEnabled
      case "kubernetes" => KubernetesConfig.kubernetesComputingUnitEnabled
      case _            => false // Any unknown types are disabled by default
    }
  }

  private def getComputingUnitResourceLimit(
      unit: ComputingUnitEntry
  ): WorkflowComputingUnitResourceLimit = {
    unit.`type` match {
      case WorkflowComputingUnitTypeEnum.local =>
        WorkflowComputingUnitResourceLimit("NaN", "NaN", "NaN")
      case WorkflowComputingUnitTypeEnum.kubernetes =>
        val podLimits: Map[String, String] = KubernetesClient.getPodLimits(unit.cuid)

        // Get GPU value by finding the exact configured resource key
        val gpuValue = podLimits.getOrElse(KubernetesConfig.gpuResourceKey, "0")

        WorkflowComputingUnitResourceLimit(
          podLimits("cpu"),
          podLimits("memory"),
          gpuValue
        )
    }
  }

  @GET
  @RolesAllowed(Array("REGULAR", "ADMIN"))
  @Produces(Array(MediaType.APPLICATION_JSON))
  @Path("/limits")
  def getComputingUnitLimitOptions(
      @Auth @unused user: SessionUser
  ): ComputingUnitLimitOptionsResponse = {
    ComputingUnitLimitOptionsResponse(
      cpuLimitOptions,
      memoryLimitOptions,
      gpuLimitOptions,
      maxNumOfWorkerNodesPerComputingUnit
    )
  }

  @GET
  @RolesAllowed(Array("REGULAR", "ADMIN"))
  @Produces(Array(MediaType.APPLICATION_JSON))
  @Path("/types")
  def getComputingUnitTypes(
      @Auth @unused user: SessionUser
  ): ComputingUnitTypesResponse = ComputingUnitTypesResponse(getSupportedComputingUnitTypes)

  /**
    * Create a new pod for the given user ID.
    *
    * @param param        The parameters containing the user ID.
    * @param conversation the conversation the unit is made in, if any
    * @return The created pod or an error response.
    */
  @POST
  @RolesAllowed(Array("REGULAR", "ADMIN"))
  @Consumes(Array(MediaType.APPLICATION_JSON))
  @Produces(Array(MediaType.APPLICATION_JSON))
  @Path("/create")
  def createWorkflowComputingUnit(
      param: WorkflowComputingUnitCreationParams,
      @Auth user: SessionUser,
      @HeaderParam(Resources.ConversationHeader) conversation: Integer = null,
      @HeaderParam(Resources.ProjectHeader) project: Integer = null
  ): DashboardWorkflowComputingUnit = {
    if (param.name.trim.isEmpty) {
      throw new ForbiddenException("Computing unit name cannot be empty.")
    }

    // Validate the unit type
    val cuType: WorkflowComputingUnitTypeEnum =
      WorkflowComputingUnitTypeEnum.lookupLiteral(param.unitType)

    // Validate that the type itself is supported
    if (!getSupportedComputingUnitTypes.contains(param.unitType))
      throw new ForbiddenException(
        s"Unit type '${param.unitType}' is not allowed. Valid options: " +
          getSupportedComputingUnitTypes.mkString(", ")
      )

    // For Kubernetes computing units, validate resource limits
    cuType match {

      // Kubernetes-specific checks
      case WorkflowComputingUnitTypeEnum.kubernetes =>
        checkNodeLimits(
          "",
          param.cpuLimit,
          param.memoryLimit,
          param.gpuLimit,
          param.jvmMemorySize
        )

        // Check if the shared-memory size is the valid size representation
        val shmQuantity =
          try {
            Quantity.parse(param.shmSize)
          } catch {
            case _: IllegalArgumentException =>
              throw new ForbiddenException(
                s"Shared-memory size '${param.shmSize}' is not a valid Kubernetes quantity " +
                  s"(examples: 64Mi, 2Gi)."
              )
          }

        val memQuantity = Quantity.parse(param.memoryLimit)

        // ensure /dev/shm upper bound ≤ container memory limit
        if (shmQuantity.compareTo(memQuantity) > 0)
          throw new ForbiddenException(
            s"Shared-memory size (${param.shmSize}) cannot exceed the total memory limit " +
              s"(${param.memoryLimit})."
          )

        param.workers.getOrElse(Nil).foreach { worker =>
          if (worker.count.exists(_ < 1))
            throw new ForbiddenException("A row of worker nodes needs at least one node.")
        }
        val workerNodes = workerNodesOf(param)
        if (workerNodes.size > maxNumOfWorkerNodesPerComputingUnit)
          throw new ForbiddenException(
            s"A computing unit may have up to $maxNumOfWorkerNodesPerComputingUnit worker " +
              s"nodes; ${workerNodes.size} were asked for."
          )
        workerNodes.foreach {
          case (index, worker) =>
            checkNodeLimits(
              s"Worker node $index: ",
              worker.cpuLimit,
              worker.memoryLimit,
              worker.gpuLimit,
              worker.jvmMemorySize
            )
        }

      // Local-specific checks
      case WorkflowComputingUnitTypeEnum.local =>
        if (param.uri.forall(_.trim.isEmpty))
          throw new ForbiddenException("URI is required for local computing units")
        if (workerNodesOf(param).nonEmpty)
          throw new ForbiddenException(
            "A local computing unit is the one machine at its URI: it has no worker nodes."
          )

      // Anything else (shouldn't happen if you keep supported types in sync)
      case _ =>
        throw new ForbiddenException(s"Unsupported computing-unit type: ${param.unitType}")
    }

    // Resolved before anything is written. Starting from an image that is not ready would
    // leave a computing-unit row behind that can never run.
    val readyImage: Option[CuratedImageResource.ReadyImage] = param.iid.map { iid =>
      CuratedImageResource
        .readyImageFor(iid)
        .getOrElse(
          throw new ForbiddenException(
            s"Image $iid is not available. It must exist and have passed its check."
          )
        )
    }
    val curatedImage: Option[String] = readyImage.map(_.ref)

    withTransaction(context) { ctx =>
      // Only Kubernetes units are quota-limited; skip the per-user lookup for local units.
      if (cuType == WorkflowComputingUnitTypeEnum.kubernetes) {
        val runningUnits = ctx.fetchCount(
          ComputingUnits.joined,
          RESOURCE.OWNER_UID
            .eq(user.getUid)
            .and(WORKFLOW_COMPUTING_UNIT.TERMINATE_TIME.isNull)
        )
        if (runningUnits >= maxNumOfRunningComputingUnitsPerUser) {
          throw InsufficientComputingUnitQuota(maxNumOfRunningComputingUnitsPerUser)
        }
      }

      val resourceJson: String = cuType match {
        // ── Kubernetes CU ───────────────────────────────────────
        case WorkflowComputingUnitTypeEnum.kubernetes =>
          Json.stringify(
            Json.obj(
              "cpuLimit" -> param.cpuLimit,
              "memoryLimit" -> param.memoryLimit,
              "gpuLimit" -> param.gpuLimit,
              "jvmMemorySize" -> param.jvmMemorySize,
              "shmSize" -> param.shmSize,
              // The name is stored with the id because a curated image can be removed
              // while a unit started from it is still up, and "what is this running?"
              // should still have an answer then.
              "iid" -> param.iid,
              "imageName" -> readyImage.flatMap(_.name),
              "curatedImage" -> curatedImage,
              // Its nodes beside its master, each in a computing_unit_node row: for a list to
              // say how many there are without asking for them.
              "workerNodes" -> workerNodesOf(param).size,
              "nodeAddresses" -> Json.arr() // filled in later
            )
          )

        // ── Local CU ─────────────────────────────────────────────
        case WorkflowComputingUnitTypeEnum.local =>
          Json.stringify(
            Json.obj(
              "cpuLimit" -> "NaN",
              "memoryLimit" -> "NaN",
              "gpuLimit" -> "NaN",
              "jvmMemorySize" -> "NaN",
              "shmSize" -> "NaN",
              // user-supplied URI goes straight in
              "nodeAddresses" -> Json.arr(param.uri.get)
            )
          )
        case _ => "{}"
      }

      val userToken = JwtAuth.jwtToken(jwtClaims(user.user))
      val cuid: Int = ComputingUnits.create(
        ctx,
        user.getUid,
        param.name,
        cuType,
        // A Kubernetes unit's address is its pod's, known once the unit has its id.
        uri = if (cuType == WorkflowComputingUnitTypeEnum.local) param.uri.get else "",
        resource = resourceJson,
        createdIn = Option(conversation),
        project = Option(project)
      )

      // The unit's folder in the file space, which every node of the unit mounts read-only and
      // where the unit is given the files of datasets and of models. It is made before the
      // pods: a pod does not start on a folder that is missing, or starts on one its kubelet
      // made as root. The file service, which writes into it, removes it once the unit ended;
      // one this transaction leaves without a unit goes the same way.
      try unitFolders.foreach(_.make(cuid))
      catch {
        case NonFatal(refused) =>
          logger.error(s"The folder of computing unit cuid=$cuid could not be made.", refused)
          throw InternalError(
            "The computing unit's folder in the file space could not be made: " +
              refused.getMessage
          )
      }

      val userDao = new UserDao(ctx.configuration())
      val ownerUser = Option(userDao.fetchOneByUid(user.getUid))
      val ownerAvatar: String =
        ownerUser.flatMap(u => Option(u.getAvatar).filter(_.nonEmpty)).orNull
      val ownerUsername: String =
        ownerUser.flatMap(u => Option(u.getName).filter(_.nonEmpty)).orNull

      val workerNodes = workerNodesOf(param)
      // Every unit has its master; a local unit is the machine at its URI, whose size is unknown.
      cuType match {
        case WorkflowComputingUnitTypeEnum.kubernetes =>
          ComputingUnitNodes.add(
            ctx,
            cuid,
            ComputingUnitNodeRoleEnum.MASTER,
            param.cpuLimit,
            param.memoryLimit,
            param.gpuLimit.toInt,
            param.iid,
            Some(KubernetesClient.generatePodName(cuid))
          )
          workerNodes.foreach {
            case (index, worker) =>
              ComputingUnitNodes.add(
                ctx,
                cuid,
                ComputingUnitNodeRoleEnum.WORKER,
                worker.cpuLimit,
                worker.memoryLimit,
                worker.gpuLimit.toInt,
                param.iid,
                Some(KubernetesClient.generateWorkerPodName(cuid, index))
              )
          }
        case _ =>
          ComputingUnitNodes.add(
            ctx,
            cuid,
            ComputingUnitNodeRoleEnum.MASTER,
            ComputingUnitNodes.Unknown,
            ComputingUnitNodes.Unknown,
            0,
            None,
            None
          )
      }

      if (cuType == WorkflowComputingUnitTypeEnum.kubernetes) {
        // 1. Update the DB with the URI
        val podUri = KubernetesClient.generatePodURI(cuid)

        val updatedResource: JsObject =
          Json
            .parse(resourceJson)
            .as[JsObject] ++
            Json.obj("nodeAddresses" -> Json.arr(podUri))

        ctx
          .update(WORKFLOW_COMPUTING_UNIT)
          .set(WORKFLOW_COMPUTING_UNIT.URI, podUri)
          .set(WORKFLOW_COMPUTING_UNIT.RESOURCE, Json.stringify(updatedResource))
          .where(WORKFLOW_COMPUTING_UNIT.CUID.eq(cuid))
          .execute()

        // 2. Launch the pod as CU, and a pod for each of its worker nodes. Each node is given
        // what the master is: they run its operators' workers, which reach what the master's do.
        def nodeEnvironment(jvmMemorySize: String, instance: Option[String]): Map[String, Any] =
          computingUnitEnvironmentVariables ++ Map(
            EnvironmentalVariable.ENV_USER_JWT_TOKEN -> userToken,
            EnvironmentalVariable.ENV_JAVA_OPTS -> s"-Xmx$jvmMemorySize"
          ) ++ observabilityComputingUnitEnv(cuid, EnvironmentalVariable.get, instance)
        try {
          KubernetesClient.createPod(
            cuid,
            param.cpuLimit,
            param.memoryLimit,
            param.gpuLimit,
            nodeEnvironment(param.jvmMemorySize, None),
            Some(param.shmSize),
            curatedImage,
            workerNodes = workerNodes.size
          )
          if (workerNodes.nonEmpty) {
            KubernetesClient.createNodePolicy(cuid)
            workerNodes.foreach {
              case (index, worker) =>
                // Its shared memory as the master's, within its own memory.
                val shm =
                  if (
                    Quantity.parse(param.shmSize).compareTo(Quantity.parse(worker.memoryLimit)) > 0
                  )
                    worker.memoryLimit
                  else param.shmSize
                KubernetesClient.createWorkerPod(
                  cuid,
                  index,
                  worker.cpuLimit,
                  worker.memoryLimit,
                  worker.gpuLimit,
                  nodeEnvironment(
                    worker.jvmMemorySize,
                    Some(KubernetesClient.generateWorkerPodName(cuid, index))
                  ),
                  Some(shm),
                  curatedImage
                )
            }
          }
        } catch {
          case e: KubernetesClientException =>
            // What was started of the unit goes with the rows this transaction leaves unmade.
            try KubernetesClient.deleteUnit(cuid)
            catch {
              case NonFatal(cleanup) =>
                logger.warn(
                  s"Failed to delete what was started of computing unit cuid=$cuid",
                  cleanup
                )
            }
            throw ComputingUnitManagingServiceException.fromKubernetes(e)
        }
      }

      val computingUnit = getComputingUnitByCuid(ctx, cuid)
      // The creator is always the owner, so the status reason is never withheld here.
      val (status, statusReason) =
        ComputingUnitHelpers.getComputingUnitStatusWithReason(computingUnit)
      DashboardWorkflowComputingUnit(
        computingUnit,
        status.toString,
        statusReason,
        ComputingUnitHelpers.getComputingUnitMetrics(computingUnit),
        isOwner = true,
        accessPrivilege = PrivilegeEnum.WRITE,
        ownerAvatar,
        ownerUsername
      )
    }
  }

  /**
    * List the computing units the current user may use: their own, and, where units are shared,
    * those shared with them.
    *
    * @param project only the units in this project, when given
    * @return A list of computing units that are not terminated.
    */
  @GET
  @RolesAllowed(Array("REGULAR", "ADMIN"))
  @Consumes(Array(MediaType.APPLICATION_JSON))
  @Produces(Array(MediaType.APPLICATION_JSON))
  @Path("")
  def listComputingUnits(
      @Auth user: SessionUser,
      @QueryParam("project") project: Integer = null
  ): List[DashboardWorkflowComputingUnit] = {
    withTransaction(context) { ctx =>
      val uid = user.getUid

      // Each active unit the user may use once, with what they may do with it, their own first.
      val unitsWithPrivilege: List[(ComputingUnitEntry, PrivilegeEnum)] = ctx
        .select(ComputingUnits.joined.fields(): _*)
        .select(Reached.LEVEL)
        .from(ComputingUnits.joined)
        .join(ComputingUnits.reached(ctx, uid))
        .on(Reached.RID.eq(WORKFLOW_COMPUTING_UNIT.CUID))
        .where(WORKFLOW_COMPUTING_UNIT.TERMINATE_TIME.isNull)
        .and(Option(project).map(RESOURCE.PROJECT.eq(_)).getOrElse(noCondition()))
        .orderBy(field(RESOURCE.OWNER_UID.eq(uid)).desc(), WORKFLOW_COMPUTING_UNIT.CUID.asc())
        .fetch()
        .asScala
        .map(row =>
          (
            ComputingUnits.entryIn(row),
            AccessLevel.ofRank(row.get(Reached.LEVEL).intValue).privilege
          )
        )
        .toList

      val userDao = new UserDao(ctx.configuration())

      val privilegeByCuid = unitsWithPrivilege.map {
        case (unit, privilege) => unit.cuid -> privilege
      }.toMap
      val candidateUnits = unitsWithPrivilege.map { case (unit, _) => unit }

      // Pod snapshots decide which Kubernetes units are still alive (by pod-name presence).
      val podSnapshots = ComputingUnitHelpers.podSnapshotsFor(candidateUnits)

      val liveUnits =
        ComputingUnitHelpers.reconcileVanishedKubernetesUnits(ctx, candidateUnits, podSnapshots)

      // Metrics only for survivors, so fetch after reconciliation.
      val podMetrics = ComputingUnitHelpers.podMetricsFor(liveUnits)

      val ownerInfoMap =
        ComputingUnitHelpers.resolveOwnerInfo(userDao, liveUnits.map(_.uid).distinct)

      liveUnits.map { unit =>
        val isOwner = unit.uid.equals(uid)
        ComputingUnitHelpers.buildDashboardUnit(
          unit,
          isOwner = isOwner,
          canViewStatusReason = isOwner,
          accessPrivilege = privilegeByCuid(unit.cuid),
          ownerInfo = ownerInfoMap,
          podSnapshots = podSnapshots,
          podMetrics = podMetrics
        )
      }
    }
  }

  /**
    * Return a fully populated [[org.apache.texera.service.resource.ComputingUnitManagingResource.DashboardWorkflowComputingUnit]] for the
    * specified `cuid`, identical to one row produced by /list. A unit the caller may not use is
    * answered as one that is not there.
    *
    * @param cuid the ID of the computing-unit to fetch
    */
  @GET
  @RolesAllowed(Array("REGULAR", "ADMIN"))
  @Produces(Array(MediaType.APPLICATION_JSON))
  @Path("/{cuid}")
  def getComputingUnitInfo(
      @PathParam("cuid") cuid: Integer,
      @Auth user: SessionUser
  ): DashboardWorkflowComputingUnit = {
    val ctx = context
    val level = ComputingUnits.levelOf(ctx, cuid, user.getUid)
    if (level < AccessLevel.Read) {
      throw unitNotFound(cuid)
    }
    val unit = getComputingUnitByCuid(ctx, cuid)
    val userDao = new UserDao(ctx.configuration())
    val ownerUser = Option(userDao.fetchOneByUid(unit.uid))
    val ownerAvatar: String =
      ownerUser.flatMap(u => Option(u.getAvatar).filter(_.nonEmpty)).orNull
    val ownerUsername: String =
      ownerUser.flatMap(u => Option(u.getName).filter(_.nonEmpty)).orNull

    val isOwner = level == AccessLevel.Own
    val (status, statusReason) = ComputingUnitHelpers.getComputingUnitStatusWithReason(unit)

    DashboardWorkflowComputingUnit(
      computingUnit = unit,
      status = status.toString,
      // The direct and regular-user listing endpoints remain owner-gated; the separate admin
      // listing authorizes administrators to view reasons without marking them as owners.
      statusReason = if (isOwner) statusReason else None,
      metrics = ComputingUnitHelpers.getComputingUnitMetrics(unit),
      isOwner = isOwner,
      accessPrivilege = level.privilege,
      ownerAvatar,
      ownerUsername
    )
  }

  /**
    * The nodes of unit `cuid`, its master first, each with the phase of its pod now ("Gone" once
    * its pod is not there; a local unit's machine is "Running"). Whoever may use the unit may see
    * them; a unit the caller may not use is answered as one that is not there.
    */
  @GET
  @RolesAllowed(Array("REGULAR", "ADMIN"))
  @Produces(Array(MediaType.APPLICATION_JSON))
  @Path("/{cuid}/nodes")
  def getComputingUnitNodes(
      @PathParam("cuid") cuid: Integer,
      @Auth user: SessionUser
  ): List[ComputingUnitNodeStatus] = {
    val ctx = context
    if (ComputingUnits.levelOf(ctx, cuid, user.getUid) < AccessLevel.Read) {
      throw unitNotFound(cuid)
    }
    val unit = getComputingUnitByCuid(ctx, cuid)
    val nodes = ComputingUnitNodes.of(ctx, cuid)
    // None when the cluster could not be asked: each pod's phase is then "Unknown".
    val phases: Option[Map[String, String]] =
      if (unit.`type` == WorkflowComputingUnitTypeEnum.kubernetes && unit.terminateTime == null)
        try Some(KubernetesClient.getUnitPodPhases(cuid))
        catch {
          case NonFatal(e) =>
            logger.warn(s"Failed to read the pods of computing unit cuid=$cuid", e)
            None
        }
      else Some(Map.empty)
    nodes.map { node =>
      val phase = node.podName match {
        case _ if node.released.isDefined => "Gone"
        case Some(pod)                    => phases.fold("Unknown")(_.getOrElse(pod, "Gone"))
        case None                         => "Running"
      }
      ComputingUnitNodeStatus(node, phase)
    }.toList
  }

  /**
    * Terminate the computing unit's pod based on the pod URI.
    *
    * @return A response indicating success or failure.
    */
  @DELETE
  @RolesAllowed(Array("REGULAR", "ADMIN"))
  @Consumes(Array(MediaType.APPLICATION_JSON))
  @Produces(Array(MediaType.APPLICATION_JSON))
  @Path("/{cuid}/terminate")
  def terminateComputingUnit(
      @PathParam("cuid") cuid: Integer,
      @Auth user: SessionUser
  ): Response = {
    val outcome: Either[Response, Option[ComputingUnitEntry]] = withTransaction(context) { ctx =>
      val unit = getComputingUnitByCuid(ctx, cuid)
      // ADMINs may terminate any unit; everyone else must own it.
      if (
        !user.isRoleOf(UserRoleEnum.ADMIN) &&
        ComputingUnits.levelOf(ctx, cuid, user.getUid) != AccessLevel.Own
      ) {
        Left(
          Response
            .status(Response.Status.BAD_REQUEST)
            .entity(s"User has no access to the computing unit")
            .build()
        )
      } else {
        // Only an ADMIN gets here as a non-owner. Read before the stamp, so a repeat tells no one.
        val notifyOwner = unit.terminateTime == null && unit.uid != user.getUid

        // A unit on Kubernetes goes with its pods, its master's and its workers', and its policy.
        if (unit.`type` == WorkflowComputingUnitTypeEnum.kubernetes) {
          KubernetesClient.deleteUnit(cuid)
        }

        val terminationReason = WorkflowComputingUnitTerminationReasonEnum.USER_REQUESTED
        val terminateTime = new Timestamp(System.currentTimeMillis())
        ComputingUnitNodes.release(ctx, Seq(cuid), terminateTime)
        ctx
          .update(WORKFLOW_COMPUTING_UNIT)
          .set(WORKFLOW_COMPUTING_UNIT.TERMINATE_TIME, terminateTime)
          .set(WORKFLOW_COMPUTING_UNIT.TERMINATION_REASON, terminationReason)
          .where(WORKFLOW_COMPUTING_UNIT.CUID.eq(cuid))
          .execute()
        val terminated =
          unit.copy(terminateTime = terminateTime, terminationReason = terminationReason)
        // owner_* describes the unit, terminated_by_* the caller: an ADMIN may terminate a unit
        // they do not own, so a single `uid`/`username` pair would mix the two identities.
        logger.info(
          s"Terminated computing unit: cuid=${unit.cuid}, name=${unit.name}, " +
            s"owner_uid=${unit.uid}, terminated_by_uid=${user.getUid}, " +
            s"terminated_by=${user.getName}, reason=${terminationReason.getLiteral}"
        )
        Right(Option.when(notifyOwner)(terminated))
      }
    }
    outcome match {
      case Left(errorResponse)        => errorResponse
      case Right(unitToNotifyOwnerOf) =>
        // After the commit, so an owner never hears of a termination that rolled back.
        unitToNotifyOwnerOf.foreach { unit =>
          try {
            Option(new UserDao(context.configuration()).fetchOneByUid(unit.uid))
              .foreach(notifyOwnerOfAdminTermination(unit, _))
          } catch {
            case NonFatal(e) =>
              logger.warn(s"Failed to notify the owner of terminated computing unit cuid=$cuid", e)
          }
        }
        Response.ok().build()
    }
  }

  /**
    * Rename a computing unit.
    *
    * @param cuid The computing unit ID.
    * @param name The new name for the computing unit.
    * @param user The authenticated user.
    * @return A response indicating success or failure.
    */
  @PUT
  @RolesAllowed(Array("REGULAR", "ADMIN"))
  @Consumes(Array(MediaType.APPLICATION_JSON))
  @Produces(Array(MediaType.APPLICATION_JSON))
  @Path("/{cuid}/rename/{name}")
  def renameComputingUnit(
      @PathParam("cuid") cuid: Integer,
      @PathParam("name") name: String,
      @Auth user: SessionUser
  ): Response =
    withTransaction(context) { ctx =>
      getComputingUnitByCuid(ctx, cuid)
      if (ComputingUnits.levelOf(ctx, cuid, user.getUid) < AccessLevel.Write) {
        Response
          .status(Response.Status.FORBIDDEN)
          .entity("User does not have permission to rename this computing unit")
          .build()
      } else if (StringUtils.isBlank(name)) {
        Response
          .status(Response.Status.BAD_REQUEST)
          .entity("Computing unit name cannot be empty or blank")
          .build()
      } else {
        // The name is the unit's resource row's, which takes it trimmed and refuses one too long.
        Resources
          .tryUpdate(ctx, cuid, name = Some(name))
          .map(refusal => Response.status(refusal.status).entity(refusal.message).build())
          .getOrElse(Response.ok().build())
      }
    }

  /**
    * Retrieves the CPU and memory metrics for a computing unit identified by its `cuid`.
    *
    * @param cuid The computing unit ID.
    * @return A `WorkflowComputingUnitMetrics` object with CPU and memory usage data.
    */
  @GET
  @RolesAllowed(Array("REGULAR", "ADMIN"))
  @Produces(Array(MediaType.APPLICATION_JSON))
  @Path("/{cuid}/metrics")
  def getComputingUnitMetricsEndpoint(
      @PathParam("cuid") cuid: String,
      @Auth user: SessionUser
  ): WorkflowComputingUnitMetrics =
    ComputingUnitHelpers.getComputingUnitMetrics(
      ownComputingUnit(context, cuid.toInt, user.getUid)
    )

  @GET
  @RolesAllowed(Array("REGULAR", "ADMIN"))
  @Produces(Array(MediaType.APPLICATION_JSON))
  @Path("/{cuid}/limits")
  def getComputingUnitResourceLimit(
      @PathParam("cuid") cuid: String,
      @Auth user: SessionUser
  ): WorkflowComputingUnitResourceLimit =
    getComputingUnitResourceLimit(ownComputingUnit(context, cuid.toInt, user.getUid))
}
