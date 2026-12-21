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
import org.apache.texera.amber.core.storage.VersionPathResolver
import org.apache.texera.amber.operator.LogicalOp
import org.apache.texera.amber.util.JSONUtils.objectMapper
import org.apache.texera.common.compiler.model.LogicalPlanPojo
import org.apache.texera.common.compiler.workflow.{
  ExternalResourceNode,
  OperationNode,
  Point,
  Port,
  Read,
  ResultNode,
  VersionNode,
  WorkflowContent,
  WorkflowSettings
}

import scala.jdk.CollectionConverters.{ListHasAsScala, SeqHasAsJava}

/**
  * Workflows for specs, made as the editor makes them: an operation of an operator, with the
  * operator's settings and a port of each of its ports; a result of each output port; and a read
  * of each result an operation reads.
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

  /** The NHANES dataset's first version, and the paths of the versions the specs' workflows read. */
  val nhanes: (Int, Int) = (12, 1)
  val egfr: (Int, Int) = (13, 1)
  val paths: VersionPathResolver = (rid, vno) =>
    Map(
      nhanes -> "/dataset/alice@example.org/NHANES/v1",
      egfr -> "/model/alice@example.org/CKD-EPI eGFR/v1"
    ).get((rid, vno))

  /** A version node `id` of version `vno` of resource `rid`. */
  def version(id: String, ids: (Int, Int)): VersionNode =
    new VersionNode(id, ids._1, ids._2, origin)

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
      results: Option[Seq[ResultNode]] = None
  ): WorkflowContent =
    new WorkflowContent(
      versions.asJava,
      external.asJava,
      results
        .getOrElse(
          operations.flatMap(node => portsOf(node).map(port => made(node.getId, port = port)))
        )
        .asJava,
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
    * output it views kept.
    */
  def ofPlan(plan: LogicalPlanPojo): WorkflowContent = {
    val operations = plan.operators.map(op => operation(op, op.operatorIdentifier.id))
    val viewed = Option(plan.opsToViewResult).getOrElse(Nil).toSet
    WorkflowOf(
      operations,
      plan.links.map { link =>
        read(
          resultOf(link.fromOpId.id, s"output-${link.fromPortId.id}"),
          link.toOpId.id,
          s"input-${link.toPortId.id}"
        )
      },
      results = Some(operations.flatMap { node =>
        portsOf(node).map(made(node.getId, viewed(node.getId), _))
      })
    )
  }

  /** `workflow` as a request carries it. */
  def json(workflow: WorkflowContent): ObjectNode = objectMapper.valueToTree(workflow)
}
