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
import com.fasterxml.jackson.databind.node.{ArrayNode, ObjectNode}
import org.apache.texera.amber.core.storage.VersionPathResolver
import org.apache.texera.amber.core.workflow.{ExecutionMode, PortIdentity, WorkflowSettings}
import org.apache.texera.amber.operator.LogicalOp
import org.apache.texera.amber.operator.udf.UiUdfParameterContract
import org.apache.texera.amber.util.JSONUtils.objectMapper
import org.apache.texera.common.compiler.WorkflowGraph.{
  DataPort,
  ParameterPort,
  ParameterPrefix,
  SettingPort,
  SettingPrefix,
  kindOfPort,
  placeOf
}
import org.apache.texera.common.compiler.model.{LogicalLink, LogicalPlanPojo}
import org.apache.texera.common.compiler.workflow.{OperationNode, Read, ResultNode, WorkflowContent}

import scala.jdk.CollectionConverters.IteratorHasAsScala

/**
  * Makes the engine's plan of a workflow (design/workflow-graph.md, "The Compiler"): the one
  * place that knows both. Each operation that is not disabled becomes the logical operator of the
  * same id, with its settings and those its setting ports read filled in; each result that such
  * an operation reads through a data port becomes a link from the output port that makes it; and
  * an operation whose result is kept has its output viewed. A version is named by its ids, and
  * its path, which the operators take, is found for whoever the workflow is compiled for. A read
  * of an external resource says where code came from, and puts nothing in the plan.
  *
  * Every file an operation reads is read through a read of a version, so a setting that names a
  * file or a version, and a UDF's parameter that takes a version, hold no path of their own: the
  * read into each fills it.
  *
  * A workflow that breaks the rules of its shape is refused ([[WorkflowGraph.of]]); an operator's
  * own errors are the compiler's to find.
  */
object WorkflowToPlan {

  // The setting of a UDF that holds its parameters, each named by its attribute
  // (frontend-react/src/lib/workflow/udf-parameters.ts).
  private val ParametersSetting = "uiParameters"

  /**
    * The settings that name a file of a version, which a scan reads, and a version as a whole,
    * which the file lister lists: what the app knows as a file and a version
    * (frontend-react/src/lib/workflow/property-schema.ts, kindsByName).
    */
  private[compiler] val VersionSettings = Seq("fileName", "datasetVersionPath")

  /** The input types of a UDF's parameter that take a version: of a dataset, or of a model. */
  private[compiler] val VersionInputTypes = UiUdfParameterContract.resourceInputTypes.values.toSet

  // Reads an operator as the compiling service read one before a workflow carried it: a setting
  // the operator does not have is left out, as Dropwizard's mapper leaves out a field.
  private val operatorReader: ObjectReader =
    objectMapper
      .readerFor(classOf[LogicalOp])
      .without(DeserializationFeature.FAIL_ON_UNKNOWN_PROPERTIES)

  /**
    * The plan of `workflow` or, with a target, of the operation that makes the target and of
    * every operation upstream of it, which views the target's result and those kept upstream of
    * it ([[LogicalPlanPojo.upstreamOf]]).
    *
    * @param paths  finds the path of each version the workflow reads, for whoever it is compiled for
    * @param target the id of the result to execute up to; None for the whole workflow
    * @throws WorkflowRefused if the workflow breaks a rule of its shape, if it reads a version
    *                         `paths` finds no path of, if an operation's settings hold a value
    *                         that a version is read into instead or are not those of an
    *                         operator, or if the target is no result of an operation that is
    *                         executed
    */
  def make(
      workflow: WorkflowContent,
      paths: VersionPathResolver,
      target: Option[String] = None
  ): LogicalPlanPojo = {
    val graph = WorkflowGraph.of(workflow)
    val executed = graph.operations.filterNot(isDisabled)
    val ids = executed.map(_.getId).toSet
    val whole = LogicalPlanPojo(
      operators = executed.map(operatorOf(_, graph, paths)).toList,
      links = graph.reads
        .flatMap(linkOf(_, graph))
        .filter(link => ids(link.fromOpId.id) && ids(link.toOpId.id))
        .toList,
      opsToViewResult = executed
        .map(_.getId)
        .filter(id => graph.results.exists(made => made.getOperation == id && made.getKept))
        .toList,
      opsToReuseResult = Nil
    )
    target.fold(whole) { id =>
      val maker = graph.result
        .get(id)
        .map(_.getOperation)
        .getOrElse(
          refuse(
            s"The workflow has no result $id to execute up to."
          )
        )
      if (!ids(maker)) refuse(s"Result $id is made by operation $maker, which is disabled.")
      whole.upstreamOf(maker)
    }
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

  // A read of a result into a data port: a link from the port that makes the result.
  private def linkOf(read: Read, graph: WorkflowGraph): Option[LogicalLink] =
    graph.result
      .get(read.getResource)
      .filter { _ =>
        kindOfPort(graph.operation(read.getOperation), read.getPort).contains(DataPort)
      }
      .map { made =>
        new LogicalLink(
          made.getOperation,
          outputPortOf(made),
          read.getOperation,
          PortIdentity(placeOf(read.getPort, "input").getOrElse(0))
        )
      }

  /**
    * The logical operator of `node`: its settings, with what its setting ports read in their
    * places, its id, type and ports, as the editor sent an operator in a plan.
    */
  private def operatorOf(
      node: OperationNode,
      graph: WorkflowGraph,
      paths: VersionPathResolver
  ): LogicalOp = {
    val operator = objectMapper.valueToTree[ObjectNode](node.getSettings)
    heldValueProblem(node, operator).foreach(refuse)
    graph.readsInto.getOrElse(node.getId, Nil).foreach(fill(operator, node, _, graph, paths))
    operator.put("operatorID", node.getId)
    operator.put("operatorType", node.getOperatorType)
    operator.set[ObjectNode]("inputPorts", objectMapper.valueToTree(node.getInputPorts))
    operator.set[ObjectNode]("outputPorts", objectMapper.valueToTree(node.getOutputPorts))
    try operatorReader.readValue[LogicalOp](operator)
    catch {
      case unread: JsonProcessingException =>
        refuse(
          s"Operation ${node.getId} is no operator the compiler reads: ${unread.getOriginalMessage}"
        )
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
          .find(parameter =>
            VersionInputTypes(parameter.path("inputType").asText()) &&
              holdsValue(parameter.get("value"))
          )
          .map { parameter =>
            val name = nameOf(parameter)
            s"Operation ${node.getId} holds a value for its parameter $name: a version is read " +
              s"into $ParameterPrefix$name instead."
          }
      )

  // A value that is there: neither null nor empty text.
  private def holdsValue(value: JsonNode): Boolean =
    value != null && !value.isNull && !(value.isTextual && value.textValue.isEmpty)

  /** The parameters of a UDF, among its settings: none for another operator. */
  private[compiler] def parametersOf(settings: ObjectNode): Seq[ObjectNode] =
    Option(settings.get(ParametersSetting)).toSeq.flatMap {
      case list: ArrayNode =>
        list.elements().asScala.collect { case each: ObjectNode => each }.toSeq
      case _ => Nil
    }

  /** The name of a UDF's parameter, which a read into it names it by. */
  private[compiler] def nameOf(parameter: ObjectNode): String =
    parameter.path("attribute").path("attributeName").asText()

  // What a read into a setting port puts into the operator's settings: the version's path, with
  // the file in it that the read names, if it names one.
  private def fill(
      operator: ObjectNode,
      node: OperationNode,
      read: Read,
      graph: WorkflowGraph,
      paths: VersionPathResolver
  ): Unit =
    kindOfPort(node, read.getPort) match {
      case Some(SettingPort) =>
        val path = pathOf(read, graph, paths)
        operator.put(
          read.getPort.stripPrefix(SettingPrefix),
          Option(read.getFile).fold(path)(file => s"$path/$file")
        )
      case Some(ParameterPort) =>
        val name = read.getPort.stripPrefix(ParameterPrefix)
        val parameter = parametersOf(operator)
          .find(nameOf(_) == name)
          .getOrElse(
            refuse(s"Operation ${node.getId} has no parameter $name to read a version into.")
          )
        parameter.put("value", pathOf(read, graph, paths))
      case _ => // a data port, or the code's: nothing of the operator's settings
    }

  // The path of the version a read into a setting port reads.
  private def pathOf(read: Read, graph: WorkflowGraph, paths: VersionPathResolver): String = {
    val version = graph.version(read.getResource)
    paths
      .resolve(version.getRid, version.getVno)
      .getOrElse(
        refuse(
          s"Read ${read.getId} is of version ${version.getVno} of resource ${version.getRid}, " +
            "which does not exist or which you may not read."
        )
      )
  }
}
