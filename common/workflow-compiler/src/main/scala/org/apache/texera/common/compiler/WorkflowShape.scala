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

import org.apache.texera.common.compiler.model.Cycles
import org.apache.texera.common.compiler.workflow.{
  ExternalResourceNode,
  OperationNode,
  Port,
  Read,
  ResultNode,
  VersionNode,
  WorkflowContent
}

import scala.jdk.CollectionConverters.ListHasAsScala

/**
  * A workflow's content read as a graph (design/workflow-graph.md, "Rules"): its nodes and edges
  * by their ids, once it is known to keep the rules of its shape. [[WorkflowShape.of]] refuses
  * one that does not, naming the node or the edge.
  */
final class WorkflowShape private (val workflow: WorkflowContent) {
  import WorkflowShape._

  val operations: Seq[OperationNode] = workflow.getOperations.asScala.toSeq
  val results: Seq[ResultNode] = workflow.getResults.asScala.toSeq
  val reads: Seq[Read] = workflow.getReads.asScala.toSeq
  private val versions: Seq[VersionNode] = workflow.getVersions.asScala.toSeq
  private val externalResources: Seq[ExternalResourceNode] =
    workflow.getExternalResources.asScala.toSeq

  val operation: Map[String, OperationNode] = operations.map(node => node.getId -> node).toMap
  val result: Map[String, ResultNode] = results.map(node => node.getId -> node).toMap
  val version: Map[String, VersionNode] = versions.map(node => node.getId -> node).toMap

  /** The reads into each operation, by the operation's id, in the workflow's order. */
  val readsInto: Map[String, Seq[Read]] = reads.groupBy(_.getOperation)

  private val externalResource: Set[String] = externalResources.map(_.getId).toSet

  /** The first rule this workflow breaks, if it breaks one. */
  private def problem: Option[String] =
    idProblem
      .orElse(operations.iterator.flatMap(portProblem).nextOption())
      .orElse(results.iterator.flatMap(resultProblem).nextOption())
      .orElse(operations.iterator.flatMap(unmadeProblem).nextOption())
      .orElse(reads.iterator.flatMap(readProblem).nextOption())
      .orElse(operations.iterator.flatMap(arityProblem).nextOption())
      .orElse(
        Cycles
          .find(operations.map(_.getId), successors)
          .map(path => s"The workflow's reads form a cycle: ${path.mkString(" -> ")}.")
      )

  // Every node and edge has an id, and no two have the same one.
  private def idProblem: Option[String] = {
    val named = Seq(
      "a version" -> versions.map(_.getId),
      "an external resource" -> externalResources.map(_.getId),
      "a result" -> results.map(_.getId),
      "an operation" -> operations.map(_.getId),
      "a read" -> reads.map(_.getId),
      "a note" -> workflow.getNotes.asScala.toSeq.map(_.getId)
    )
    named
      .collectFirst {
        case (kind, ids) if ids.exists(id => id == null || id.isEmpty) =>
          s"The workflow has $kind with no id."
      }
      .orElse {
        val ids = named.flatMap(_._2)
        ids.diff(ids.distinct).headOption.map(id => s"Two things of the workflow have the id $id.")
      }
  }

  // Each port of an operation is named for its side and its place on it, once.
  private def portProblem(node: OperationNode): Option[String] = {
    def sideProblem(side: String, ports: java.util.List[Port]): Option[String] =
      if (ports == null) Some(s"Operation ${node.getId} lists no $side ports.")
      else {
        val ids = ports.asScala.toSeq.map(port => Option(port).map(_.getPortID).orNull)
        ids
          .find(id => placeOf(id, side).isEmpty)
          .map(id => s"Operation ${node.getId} has a port $id, which is not named $side-<place>.")
          .orElse(
            ids
              .diff(ids.distinct)
              .headOption
              .map(id => s"Operation ${node.getId} has two ports $id.")
          )
      }
    sideProblem(Input, node.getInputPorts).orElse(sideProblem(Output, node.getOutputPorts))
  }

  // A result is made by an output port of an operation of the workflow, the only one it makes.
  private def resultProblem(node: ResultNode): Option[String] = {
    val (id, port) = (node.getId, node.getPort)
    operation.get(node.getOperation) match {
      case None =>
        Some(
          s"Result $id is made by operation ${node.getOperation}, which the workflow does not have."
        )
      case Some(maker) if !portIds(maker.getOutputPorts).contains(port) =>
        Some(s"Result $id is made by port $port, which operation ${maker.getId} has no output of.")
      case Some(maker) =>
        results
          .find(other =>
            other.getOperation == maker.getId && other.getPort == port && other.getId != id
          )
          .map(other =>
            s"Output port $port of operation ${maker.getId} makes $id and ${other.getId}."
          )
    }
  }

  // Each output port of an operation makes a result.
  private def unmadeProblem(node: OperationNode): Option[String] =
    portIds(node.getOutputPorts)
      .find(port =>
        !results.exists(made => made.getOperation == node.getId && made.getPort == port)
      )
      .map(port => s"Output port $port of operation ${node.getId} makes no result.")

  // A read reads a node of the workflow into a port its operation has, which takes what it reads.
  private def readProblem(read: Read): Option[String] = {
    val (id, what, port) = (read.getId, read.getResource, read.getPort)
    operation.get(read.getOperation) match {
      case None =>
        Some(s"Read $id is into operation ${read.getOperation}, which the workflow does not have.")
      case Some(_)
          if !(result.contains(what) || version.contains(what) || externalResource(what)) =>
        Some(s"Read $id reads $what, which the workflow does not have.")
      case Some(reader) =>
        val into = s"Read $id reads $what into $port of operation ${reader.getId}"
        kindOfPort(reader, port) match {
          case None => Some(s"$into, which has no such port.")
          case Some(DataPort) if !result.contains(what) =>
            Some(s"$into: a data port reads results.")
          case Some(SettingPort) if !version.contains(what) =>
            Some(s"$into: a setting reads a version of a dataset or of a model.")
          case Some(ParameterPort) if !version.contains(what) =>
            Some(s"$into: a parameter reads a version of a dataset or of a model.")
          case Some(ParameterPort) if read.getFile != null =>
            Some(s"$into: a parameter reads a version as a whole, not a file of it.")
          case Some(CodePort) if !externalResource(what) =>
            Some(s"$into: code is read from an external resource.")
          case Some(_) => None
        }
    }
  }

  // A setting takes one resource, and so does a data port that reads one result at most.
  private def arityProblem(node: OperationNode): Option[String] = {
    val single = node.getInputPorts.asScala.collect {
      case port if java.lang.Boolean.TRUE == port.getDisallowMultiInputs => port.getPortID
    }.toSet
    readsInto
      .getOrElse(node.getId, Nil)
      .groupBy(_.getPort)
      .collectFirst {
        case (port, twice)
            if twice.size > 1 && (single(port) || kindOfPort(node, port).exists(_.single)) =>
          s"Operation ${node.getId} reads ${twice.map(_.getResource).mkString(" and ")} into " +
            s"$port, which takes one."
      }
  }

  // The operations that read a result of each operation, through a data port.
  private def successors: Map[String, Seq[String]] =
    reads
      .flatMap(read => result.get(read.getResource).map(_.getOperation -> read.getOperation))
      .groupMap(_._1)(_._2)
}

object WorkflowShape {

  private val Input = "input"
  private val Output = "output"

  /** What a port of an operation is, by how a read names it (design/workflow-graph.md). */
  sealed abstract class PortKind(val single: Boolean)

  /** A data port, `input-0`: it reads results. */
  case object DataPort extends PortKind(single = false)

  /** `setting:<key>`: a setting that names a file of a version or a version, which it fills. */
  case object SettingPort extends PortKind(single = true)

  /** `parameter:<name>`: a parameter of a UDF that takes a version. */
  case object ParameterPort extends PortKind(single = true)

  /** `code`: what the operation's code was made from, one read for each file. */
  case object CodePort extends PortKind(single = false)

  val SettingPrefix = "setting:"
  val ParameterPrefix = "parameter:"
  val Code = "code"

  /**
    * `workflow` read as a graph.
    *
    * @throws WorkflowRefused if it breaks a rule of its shape, with the first one it breaks
    */
  def of(workflow: WorkflowContent): WorkflowShape = {
    def refuse(problem: String): Nothing = throw new WorkflowRefused(problem)
    if (workflow == null) refuse("The request has no workflow.")
    Seq(
      ("versions", "version", workflow.getVersions),
      ("external resources", "external resource", workflow.getExternalResources),
      ("results", "result", workflow.getResults),
      ("operations", "operation", workflow.getOperations),
      ("reads", "read", workflow.getReads),
      ("notes", "note", workflow.getNotes)
    ).foreach {
      case (many, one, nodes) =>
        if (nodes == null) refuse(s"The workflow lists no $many.")
        // Asked by looking at each: an immutable list throws on being asked for null.
        if (nodes.asScala.exists(_ == null)) refuse(s"The workflow lists a $one that is null.")
    }
    if (workflow.getSettings == null) refuse("The workflow has no settings.")
    val shape = new WorkflowShape(workflow)
    shape.problem.foreach(refuse)
    shape
  }

  /** The place of port `id` on its `side` of its operation: `input-2` is the third input port. */
  def placeOf(id: String, side: String): Option[Int] =
    Option(id).collect { case PortName(`side`, place) => place.toInt }

  private val PortName = "(input|output)-(0|[1-9][0-9]{0,8})".r

  private def portIds(ports: java.util.List[Port]): Seq[String] =
    ports.asScala.toSeq.map(_.getPortID)

  /** What port `port` of operation `node` is, if the operation has it. */
  def kindOfPort(node: OperationNode, port: String): Option[PortKind] =
    Option(port).flatMap {
      case Code => Some(CodePort)
      case setting if setting.startsWith(SettingPrefix) && setting.length > SettingPrefix.length =>
        Some(SettingPort)
      case parameter
          if parameter.startsWith(ParameterPrefix) && parameter.length > ParameterPrefix.length =>
        Some(ParameterPort)
      case data if portIds(node.getInputPorts).contains(data) => Some(DataPort)
      case _                                                  => None
    }
}
