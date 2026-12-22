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

package org.apache.texera.common.compiler

import com.fasterxml.jackson.databind.node.ObjectNode
import org.apache.texera.amber.core.storage.{ResultTable, ResultTableResolver, VersionPathResolver}
import org.apache.texera.amber.operator.LogicalOp
import org.apache.texera.amber.util.JSONUtils.objectMapper
import org.apache.texera.common.compiler.WorkflowGraph.{
  ParameterPrefix,
  SettingPrefix,
  VersionSettings,
  nameOf,
  parametersOf,
  takesVersion
}
import org.apache.texera.common.compiler.model.LogicalPlanPojo
import org.apache.texera.common.compiler.workflow.{
  ExternalResourceNode,
  OperationNode,
  Point,
  Port,
  Read,
  ResultNode,
  ResultVersionNode,
  VersionNode,
  WorkflowContent,
  WorkflowSettings
}

import java.net.URI
import java.nio.file.Paths
import scala.jdk.CollectionConverters.{ListHasAsScala, SeqHasAsJava}

/**
  * Workflows for specs, made as the editor makes them: an operation of an operator, with the
  * operator's settings and a port of each of its ports; a result of each output port; a read of
  * each result an operation reads; and a read of a version for each file or version it reads.
  */
object WorkflowOf {

  val origin = new Point(0.0, 0.0)

  private def ports(side: String, count: Int): java.util.List[Port] =
    (0 until count).map(place => new Port(s"$side-$place")).asJava

  /** An operation of `op`'s operator type, with `op`'s settings. */
  def operation(op: LogicalOp, id: String): OperationNode = {
    val settings = objectMapper.valueToTree[ObjectNode](op)
    val operatorType = settings.get("operatorType").asText()
    Seq("operatorID", "operatorType", "operatorVersion", "inputPorts", "outputPorts")
      .foreach(settings.remove)
    new OperationNode(
      id,
      operatorType,
      "test",
      objectMapper.convertValue(settings, classOf[java.util.Map[String, Object]]),
      ports("input", op.operatorInfo.inputPorts.size),
      ports("output", op.operatorInfo.outputPorts.size),
      origin
    )
  }

  /** The id of the result output port `port` of operation `maker` makes. */
  def resultOf(maker: String, port: String = "output-0"): String = s"$maker:$port"

  /** What output port `port` of operation `maker` makes. */
  def made(maker: String, kept: Boolean = false, port: String = "output-0"): ResultNode =
    new ResultNode(resultOf(maker, port), maker, port, kept, origin)

  /** The NHANES dataset's first version, and the CKD-EPI eGFR model's. */
  val nhanes: (Int, Int) = (12, 1)
  val egfr: (Int, Int) = (13, 1)

  /**
    * The version that stands for the local disk, which the fixtures take for one version of one
    * dataset (FixtureInputs): its path is the disk's root, so a fixture file is the file of it
    * at the file's path from the root.
    */
  val disk: (Int, Int) = (11, 1)

  /**
    * The versions the specs' workflows read, by the path their operators name each by: the two
    * above, the fixture dataset and model versions (TestOperators.fixtureRepositoryVersions), and
    * the local disk.
    */
  val versions: Map[String, (Int, Int)] = Map(
    "/dataset/alice@example.org/NHANES/v1" -> nhanes,
    "/model/alice@example.org/CKD-EPI eGFR/v1" -> egfr,
    "/dataset/owner@x.com/sales/v1" -> (1, 1),
    "/model/owner@x.com/iris/v2" -> (2, 2),
    "" -> disk
  )

  /** Finds the path of each of `versions`, for whoever the specs compile for. */
  def pathsOf(versions: Map[String, (Int, Int)]): VersionPathResolver =
    (rid, vno) => versions.collectFirst { case (path, ids) if ids == ((rid, vno)) => path }

  /** Finds the path of each of [[versions]], for whoever the specs compile for. */
  val paths: VersionPathResolver = pathsOf(versions)

  /** Finds the table of each version of a result in `tables`, by its ids, for whoever the specs compile for. */
  def tablesOf(tables: Map[(Int, Int), ResultTable]): ResultTableResolver =
    (rid, vno) => tables.get((rid, vno))

  /** Finds no version of a result: the specs' workflows read none unless a spec gives some. */
  val tables: ResultTableResolver = tablesOf(Map.empty)

  /** A version node `id` of version `vno` of resource `rid`. */
  def version(id: String, ids: (Int, Int)): VersionNode =
    new VersionNode(id, ids._1, ids._2, origin)

  /** A node `id` of version `vno` of the result `rid`. */
  def resultVersion(id: String, ids: (Int, Int)): ResultVersionNode =
    new ResultVersionNode(id, ids._1, ids._2, origin)

  /** A read of `resource` into port `port` of operation `reader`. */
  def read(resource: String, reader: String, port: String = "input-0"): Read =
    new Read(s"$resource->$reader:$port", resource, reader, port)

  /**
    * The workflow of `operations` and `reads`, of batches of 400 tuples, with a result of each
    * output port, none kept, unless `results` names them.
    */
  def apply(
      operations: Seq[OperationNode],
      reads: Seq[Read] = Nil,
      versions: Seq[VersionNode] = Nil,
      external: Seq[ExternalResourceNode] = Nil,
      results: Option[Seq[ResultNode]] = None,
      resultVersions: Seq[ResultVersionNode] = Nil
  ): WorkflowContent =
    new WorkflowContent(
      versions.asJava,
      external.asJava,
      results
        .getOrElse(
          operations.flatMap(node => portsOf(node).map(port => made(node.getId, port = port)))
        )
        .asJava,
      resultVersions.asJava,
      operations.asJava,
      reads.asJava,
      java.util.List.of(),
      new WorkflowSettings(400)
    )

  private def portsOf(node: OperationNode): Seq[String] =
    node.getOutputPorts.asScala.toSeq.map(_.getPortID)

  /**
    * The workflow whose plan is `plan` ([[WorkflowToPlan.make]]): an operation of each of its
    * operators, a read of a result for each of its links, and the results of the operators whose
    * output it views kept. A path an operator holds, in a setting that names a file or a version
    * or in a UDF's parameter that takes a version, is read from the version of `versions` it is
    * in, as the editor sends it: the setting or the parameter holds nothing, and a read of the
    * version into its port names the file the path goes on to. Of the spec workflows' versions,
    * the local disk holds every absolute path that no other one holds.
    *
    * @param versions the versions the paths are in, by the path of each
    * @throws IllegalArgumentException if a path is in none of `versions`, or if a parameter's is
    *                                  no version's
    */
  def ofPlan(
      plan: LogicalPlanPojo,
      versions: Map[String, (Int, Int)] = WorkflowOf.versions
  ): WorkflowContent = {
    val reading = plan.operators.map(op => readingVersions(op, versions))
    val operations = reading.map(_._1)
    val versionReads = reading.flatMap(_._2)
    val viewed = Option(plan.opsToViewResult).getOrElse(Nil).toSet
    WorkflowOf(
      operations,
      versionReads.map(_._2) ++ plan.links.map { link =>
        read(
          resultOf(link.fromOpId.id, s"output-${link.fromPortId.id}"),
          link.toOpId.id,
          s"input-${link.toPortId.id}"
        )
      },
      versionReads.map(_._1).distinct.map(ids => version(versionId(ids), ids)),
      results = Some(operations.flatMap { node =>
        portsOf(node).map(made(node.getId, viewed(node.getId), _))
      })
    )
  }

  private def versionId(ids: (Int, Int)): String = s"version-${ids._1}-${ids._2}"

  // An operation of `op` whose settings hold no path, and a read of the version each held path is
  // in, with the version's ids.
  private def readingVersions(
      op: LogicalOp,
      versions: Map[String, (Int, Int)]
  ): (OperationNode, Seq[((Int, Int), Read)]) = {
    val id = op.operatorIdentifier.id
    val node = operation(op, id)
    val settings = objectMapper.valueToTree[ObjectNode](node.getSettings)
    val ofSettings = VersionSettings.flatMap { key =>
      Option(settings.get(key)).filter(value => value.isTextual && value.textValue.nonEmpty).map {
        value =>
          settings.remove(key)
          val (ids, file) = holding(pathOf(value.textValue), versions)
          ids -> read(versionId(ids), id, s"$SettingPrefix$key")._file(file.orNull)
      }
    }
    val ofParameters = parametersOf(settings).flatMap { parameter =>
      Option(parameter.path("value").asText())
        .filter(value => value.nonEmpty && takesVersion(parameter))
        .map { value =>
          parameter.put("value", "")
          // A parameter reads a version as a whole, so its path is a version's.
          val ids = versions.getOrElse(
            value,
            throw new IllegalArgumentException(s"$value is none of the versions $versions.")
          )
          ids -> read(versionId(ids), id, s"$ParameterPrefix${nameOf(parameter)}")
        }
    }
    node.setSettings(objectMapper.convertValue(settings, classOf[java.util.Map[String, Object]]))
    (node, ofSettings ++ ofParameters)
  }

  // A path an operator holds as a path: the fixtures hold a local file as its `file:` URI.
  private def pathOf(held: String): String =
    if (held.startsWith("file:")) Paths.get(URI.create(held)).toString else held

  // The version of `versions` with the longest path that `path` is, or is a file of, and the
  // path of the file in it if it names one.
  private def holding(
      path: String,
      versions: Map[String, (Int, Int)]
  ): ((Int, Int), Option[String]) =
    versions.toSeq
      .filter { case (version, _) => path == version || path.startsWith(s"$version/") }
      .maxByOption(_._1.length)
      .map {
        case (version, ids) =>
          ids -> Option(path.stripPrefix(version).stripPrefix("/")).filter(_.nonEmpty)
      }
      .getOrElse(
        throw new IllegalArgumentException(s"$path is in none of the versions $versions.")
      )

  /** `workflow` as a request carries it. */
  def json(workflow: WorkflowContent): ObjectNode = objectMapper.valueToTree(workflow)
}
