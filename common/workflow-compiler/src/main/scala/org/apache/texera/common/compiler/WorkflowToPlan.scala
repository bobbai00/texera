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

import com.fasterxml.jackson.core.JsonProcessingException
import com.fasterxml.jackson.databind.{DeserializationFeature, JsonNode, ObjectReader}
import com.fasterxml.jackson.databind.node.ObjectNode
import org.apache.texera.amber.core.storage.{ResultTableResolver, VersionPathResolver}
import org.apache.texera.amber.core.workflow.{ExecutionMode, PortIdentity, WorkflowSettings}
import org.apache.texera.amber.operator.LogicalOp
import org.apache.texera.amber.operator.source.result.ResultScanSourceOpDesc
import org.apache.texera.amber.util.JSONUtils.objectMapper
import org.apache.texera.common.compiler.WorkflowGraph.{
  DataPort,
  ParameterPort,
  ParameterPrefix,
  SettingPort,
  SettingPrefix,
  VersionSettings,
  kindOfPort,
  nameOf,
  parametersOf,
  placeOf,
  takesVersion
}
import org.apache.texera.common.compiler.model.{LogicalLink, LogicalPlanPojo}
import org.apache.texera.common.compiler.workflow.{
  OperationNode,
  Read,
  ResultNode,
  ResultVersionNode,
  WorkflowContent
}

import scala.collection.mutable

/**
  * Makes the engine's plan of a workflow (design/workflow-graph.md, "The Compiler"): the one
  * place that knows both. Each operation that is not disabled becomes the logical operator of the
  * same id, with its settings and those its setting ports read filled in; each result that such
  * an operation reads through a data port becomes a link from the output port that makes it; and
  * an operation whose result is kept has its output viewed. A version is named by its ids, and
  * its path, which the operators take, is found for whoever the workflow is compiled for. A
  * version of a result, which a data port reads, becomes an operator of the same id that reads
  * the table the version holds ([[ResultScanSourceOpDesc]]), found for whoever the workflow is
  * compiled for, and a link from it. A read of an external resource says where code came from,
  * and puts nothing in the plan.
  *
  * Every file an operation reads is read through a read of a version, so a setting that names a
  * file or a version, and a UDF's parameter that takes a version, hold no path of their own: the
  * read into each fills it.
  *
  * A workflow that breaks the rules of its shape is refused ([[WorkflowGraph.of]]). An operation
  * that cannot be made an operator, as one that reads a version its user may not read, refuses a
  * run that needs it, and is said, beside the others, to the editor ([[forEditing]]); an
  * operator's own errors are the compiler's to find.
  */
object WorkflowToPlan {

  // Reads an operator as the compiling service read one before a workflow carried it: a setting
  // the operator does not have is left out, as Dropwizard's mapper leaves out a field.
  private val operatorReader: ObjectReader =
    objectMapper
      .readerFor(classOf[LogicalOp])
      .without(DeserializationFeature.FAIL_ON_UNKNOWN_PROPERTIES)

  /**
    * The plan to run `workflow` or, with a target, the operation that makes the target and every
    * operation upstream of it, which views the target's result and those kept upstream of it.
    * Only what the run needs is compiled: an operation it does not need, as one that reads a
    * version its user may not read, does not keep it from running.
    *
    * @param paths  finds the path of each version the workflow reads, for whoever it is compiled for
    * @param tables finds the table of each version of a result the workflow reads, for whoever it
    *               is compiled for
    * @param target the id of the result to execute up to; None for the whole workflow
    * @throws WorkflowRefused if the workflow breaks a rule of its shape, if the target is no
    *                         result of an operation that is executed, or if an operation the run
    *                         needs cannot be made an operator ([[forEditing]] says why)
    */
  def make(
      workflow: WorkflowContent,
      paths: VersionPathResolver,
      tables: ResultTableResolver,
      target: Option[String] = None
  ): LogicalPlanPojo = {
    val graph = WorkflowGraph.of(workflow)
    val executed = graph.operations.filterNot(isDisabled)
    val ids = executed.map(_.getId).toSet
    val maker = target.map { id =>
      val made = graph.result
        .get(id)
        .map(_.getOperation)
        .getOrElse(refuse(s"The workflow has no result $id to execute up to."))
      if (!ids(made)) refuse(s"Result $id is made by operation $made, which is disabled.")
      made
    }
    val needed = maker.fold(ids)(upstreamOf(graph, ids, _))
    val (operators, problems) =
      operatorsOf(executed.filter(node => needed(node.getId)), graph, paths, tables)
    problems.headOption.foreach { case (_, problem) => refuse(problem) }
    planOf(graph, operators, maker)
  }

  /**
    * The plan of `workflow` as the editor compiles it, of each operation that is not disabled and
    * can be made an operator, with why each other one cannot: it holds a value where a version is
    * read into it instead, it reads a version or a version of a result its user may not read, or
    * its settings are not an operator's. Those are left out of the plan, which is compiled all the
    * same.
    *
    * @return the plan, and the problem of each operation left out of it, by the operation's id
    * @throws WorkflowRefused if the workflow breaks a rule of its shape
    */
  def forEditing(
      workflow: WorkflowContent,
      paths: VersionPathResolver,
      tables: ResultTableResolver
  ): (LogicalPlanPojo, Map[String, String]) = {
    val graph = WorkflowGraph.of(workflow)
    val (operators, problems) =
      operatorsOf(graph.operations.filterNot(isDisabled), graph, paths, tables)
    (planOf(graph, operators, None), problems.toMap)
  }

  // The operators of `nodes`, with those that read the versions of results they read, and the
  // problem of each node that cannot be made one, in order.
  private def operatorsOf(
      nodes: Seq[OperationNode],
      graph: WorkflowGraph,
      paths: VersionPathResolver,
      tables: ResultTableResolver
  ): (Seq[LogicalOp], Seq[(String, String)]) = {
    val (problems, made) = nodes.partitionMap { node =>
      operatorOf(node, graph, paths)
        .flatMap(operator => scansOf(node, graph, tables).map(operator +: _))
        .left
        .map(node.getId -> _)
    }
    (made.flatten.distinctBy(_.operatorIdentifier), problems)
  }

  // The operators that read the versions of results `node` reads through its data ports, each
  // with the id of the version's node; or why one cannot be read.
  private def scansOf(
      node: OperationNode,
      graph: WorkflowGraph,
      tables: ResultTableResolver
  ): Either[String, Seq[LogicalOp]] = {
    val read = graph.readsInto.getOrElse(node.getId, Nil).flatMap { read =>
      graph.resultVersion.get(read.getResource).map(read -> _)
    }
    read.foldLeft[Either[String, Seq[LogicalOp]]](Right(Nil)) {
      case (scans, (read, version)) =>
        scans.flatMap(made => scanOf(read, version, tables).map(made :+ _))
    }
  }

  // The operator that reads the table version `version` of a result holds, which `read` reads.
  private def scanOf(
      read: Read,
      version: ResultVersionNode,
      tables: ResultTableResolver
  ): Either[String, LogicalOp] =
    tables
      .resolve(version.getRid, version.getVno)
      .toRight(
        s"Read ${read.getId} is of version ${version.getVno} of result ${version.getRid}, " +
          "which does not exist or which you may not read."
      )
      .map { table =>
        val scan = new ResultScanSourceOpDesc
        scan.setOperatorId(version.getId)
        scan.uri = table.uri.toString
        scan.columns = table.schema.attributes
        scan
      }

  // The plan of `operators`: the links between them, and the results it views, those kept and the
  // target's maker's.
  private def planOf(
      graph: WorkflowGraph,
      operators: Seq[LogicalOp],
      maker: Option[String]
  ): LogicalPlanPojo = {
    val ids = operators.map(_.operatorIdentifier.id).toSet
    val kept = graph.results.filter(_.getKept).map(_.getOperation).toSet
    LogicalPlanPojo(
      operators = operators.toList,
      links = graph.reads
        .flatMap(linkOf(_, graph))
        .filter(link => ids(link.fromOpId.id) && ids(link.toOpId.id))
        .toList,
      opsToViewResult =
        (graph.operations.map(_.getId).filter(id => ids(id) && kept(id)) ++ maker).distinct.toList,
      opsToReuseResult = Nil
    )
  }

  // `maker`, and each executed operation whose result it reads through a data port, as far back as
  // they go.
  private def upstreamOf(
      graph: WorkflowGraph,
      executed: Set[String],
      maker: String
  ): Set[String] = {
    val needed = mutable.Set.empty[String]
    val pending = mutable.Stack(maker)
    while (pending.nonEmpty) {
      val id = pending.pop()
      if (needed.add(id)) {
        graph.readsInto
          .getOrElse(id, Nil)
          .flatMap(linkOf(_, graph))
          .map(_.fromOpId.id)
          .filter(executed)
          .foreach(pending.push)
      }
    }
    needed.toSet
  }

  /**
    * The settings `workflow` is executed with, as the engine reads them: its own, and the site's
    * mode where it names none.
    *
    * @throws WorkflowRefused if it has no settings, or names no size of a batch
    */
  def settingsOf(workflow: WorkflowContent): WorkflowSettings = {
    val settings = Option(workflow).flatMap(content => Option(content.getSettings))
    val size = settings
      .flatMap(each => Option(each.getDataTransferBatchSize))
      .getOrElse(
        refuse("The workflow's settings name no size of a batch.")
      )
    val defaults = WorkflowSettings(dataTransferBatchSize = size.intValue)
    settings
      .flatMap(each => Option(each.getExecutionMode))
      .fold(defaults)(mode => defaults.copy(executionMode = ExecutionMode.valueOf(mode.name)))
  }

  /** The output port that makes `result`, as the engine names a port. */
  def outputPortOf(result: ResultNode): PortIdentity =
    PortIdentity(placeOf(result.getPort, "output").getOrElse(0))

  private def refuse(problem: String): Nothing = throw new WorkflowRefused(problem)

  private def isDisabled(node: OperationNode): Boolean =
    java.lang.Boolean.TRUE == node.getDisabled

  // A read of a result into a data port: a link from the port that makes the result. A read of a
  // version of a result: a link from the operator that reads the version's table, which has the
  // id of the version's node.
  private def linkOf(read: Read, graph: WorkflowGraph): Option[LogicalLink] = {
    val from = graph.result
      .get(read.getResource)
      .map(made => (made.getOperation, outputPortOf(made)))
      .orElse(
        graph.resultVersion.get(read.getResource).map(version => (version.getId, PortIdentity(0)))
      )
    from
      .filter { _ =>
        kindOfPort(graph.operation(read.getOperation), read.getPort).contains(DataPort)
      }
      .map {
        case (operator, port) =>
          new LogicalLink(
            operator,
            port,
            read.getOperation,
            PortIdentity(placeOf(read.getPort, "input").getOrElse(0))
          )
      }
  }

  /**
    * The logical operator of `node`: its settings, with what its setting ports read in their
    * places, its id, type and ports, as the editor sent an operator in a plan; or why it cannot be
    * made one.
    */
  private def operatorOf(
      node: OperationNode,
      graph: WorkflowGraph,
      paths: VersionPathResolver
  ): Either[String, LogicalOp] = {
    val operator = objectMapper.valueToTree[ObjectNode](node.getSettings)
    val reads = graph.readsInto.getOrElse(node.getId, Nil)
    heldValueProblem(node, operator)
      .orElse(reads.iterator.flatMap(fill(operator, node, _, graph, paths)).nextOption())
      .toLeft {
        operator.put("operatorID", node.getId)
        operator.put("operatorType", node.getOperatorType)
        operator.set[ObjectNode]("inputPorts", objectMapper.valueToTree(node.getInputPorts))
        operator.set[ObjectNode]("outputPorts", objectMapper.valueToTree(node.getOutputPorts))
        operator
      }
      .flatMap { filled =>
        try Right(operatorReader.readValue[LogicalOp](filled))
        catch {
          case unread: JsonProcessingException =>
            val why = unread.getOriginalMessage
            Left(s"Operation ${node.getId} is no operator the compiler reads: $why")
        }
      }
  }

  // The first setting or parameter of `node` that takes a version and holds a value of its own,
  // as a refusal: a version is read into it instead, which fills it.
  private def heldValueProblem(node: OperationNode, settings: ObjectNode): Option[String] =
    VersionSettings
      .find(key => holdsValue(settings.get(key)))
      .map(key =>
        s"Operation ${node.getId} holds a value for its setting $key: a version is read into " +
          s"$SettingPrefix$key instead."
      )
      .orElse(
        parametersOf(settings)
          .find(parameter => takesVersion(parameter) && holdsValue(parameter.get("value")))
          .map { parameter =>
            val name = nameOf(parameter)
            s"Operation ${node.getId} holds a value for its parameter $name: a version is read " +
              s"into $ParameterPrefix$name instead."
          }
      )

  // A value that is there: neither null nor empty text.
  private def holdsValue(value: JsonNode): Boolean =
    value != null && !value.isNull && !(value.isTextual && value.textValue.isEmpty)

  // What a read into a setting or a parameter puts into the operator's settings: the version's
  // path, with the file in it that the read names, if it names one; or why it cannot. The graph
  // has checked that the setting takes a version and that the parameter is the operation's.
  private def fill(
      operator: ObjectNode,
      node: OperationNode,
      read: Read,
      graph: WorkflowGraph,
      paths: VersionPathResolver
  ): Option[String] = {
    val put: Option[String => Unit] = kindOfPort(node, read.getPort) match {
      case Some(SettingPort) =>
        val key = read.getPort.stripPrefix(SettingPrefix)
        Some(path => operator.put(key, Option(read.getFile).fold(path)(file => s"$path/$file")))
      case Some(ParameterPort) =>
        val name = read.getPort.stripPrefix(ParameterPrefix)
        Some(path => parametersOf(operator).filter(nameOf(_) == name).foreach(_.put("value", path)))
      case _ => None // a data port, or the code's: nothing of the operator's settings
    }
    put.flatMap(into => pathOf(read, graph, paths).map(into).left.toOption)
  }

  // The path of the version a read into a setting or a parameter reads, or why there is none.
  private def pathOf(
      read: Read,
      graph: WorkflowGraph,
      paths: VersionPathResolver
  ): Either[String, String] = {
    val version = graph.version(read.getResource)
    paths
      .resolve(version.getRid, version.getVno)
      .toRight(
        s"Read ${read.getId} is of version ${version.getVno} of resource ${version.getRid}, " +
          "which does not exist or which you may not read."
      )
  }
}
