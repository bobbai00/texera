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
import com.google.protobuf.timestamp.Timestamp
import com.typesafe.scalalogging.{LazyLogging, Logger}
import org.apache.commons.vfs2.FileNotFoundException
import org.apache.texera.common.compiler.WorkflowCompiler.{
  bindResources,
  collectOutputSchemaFromPhysicalPlan,
  convertErrorListToWorkflowFatalErrorMap,
  normalizeStateReferences,
  unbindableStateReferences
}
import org.apache.texera.common.compiler.model.{LogicalPlan, LogicalPlanPojo}
import org.apache.texera.amber.core.executor.{OpExecWithCode, OperatorInputs}
import org.apache.texera.amber.core.state.StateReferencing.{
  literalReferences,
  noLoopVariableReferences,
  textReferences
}
import org.apache.texera.amber.core.storage.RepositoryVersionResolver
import org.apache.texera.amber.core.tuple.Schema
import org.apache.texera.amber.core.virtualidentity.OperatorIdentity
import org.apache.texera.amber.core.workflow.{
  GlobalPortIdentity,
  PhysicalLink,
  PhysicalOp,
  PhysicalPlan,
  PortIdentity,
  OnRole,
  BoundEnvironment,
  PythonEnvironmentRef,
  RepositoryMounts,
  WorkflowContext
}
import org.apache.texera.amber.core.workflowruntimestate.FatalErrorType.COMPILATION_ERROR
import org.apache.texera.amber.core.workflowruntimestate.WorkflowFatalError
import org.apache.texera.amber.operator.PythonOperatorDescriptor.{
  checkedText,
  loopVariableLookup,
  runsAtStartup,
  textDecidesSchema
}
import org.apache.texera.amber.operator.{LogicalOp, PythonOperatorDescriptor}
import org.apache.texera.amber.util.JSONUtils.objectMapper
import org.apache.texera.amber.util.StackTraceUtils.getStackTraceWithAllCauses

import java.net.URISyntaxException
import java.time.Instant
import scala.collection.immutable.VectorMap
import scala.collection.mutable
import scala.collection.mutable.ArrayBuffer
import scala.jdk.CollectionConverters.IteratorHasAsScala
import scala.util.{Failure, Success, Try}

object WorkflowCompiler {
  // util function to convert the error list to an error map, and report the errors in the log
  private def convertErrorListToWorkflowFatalErrorMap(
      logger: Logger,
      errorList: List[(OperatorIdentity, Throwable)]
  ): Map[OperatorIdentity, WorkflowFatalError] = {
    val opIdToError = mutable.Map[OperatorIdentity, WorkflowFatalError]()
    errorList.foreach {
      case (opId, err) =>
        // map each error to WorkflowFatalError, and report them in the log
        logger.error(s"Error occurred in logical plan compilation for opId: $opId", err)
        // keep only the first error per operator: it is the root cause (e.g. a file
        // resolution failure), while later stages re-fail on the same operator with
        // less specific messages (e.g. schema propagation seeing an unresolved file)
        if (!opIdToError.contains(opId)) {
          opIdToError += (opId -> WorkflowFatalError(
            COMPILATION_ERROR,
            Timestamp(Instant.now),
            err.toString,
            getStackTraceWithAllCauses(err),
            opId.id
          ))
        }
    }
    opIdToError.toMap
  }

  /**
    * Makes `logicalOp`'s `stateReferences` sidecar final, before its physical plan serializes it
    * into the executor's descString. Inside a loop block it adds every whole-string `$name` value
    * of the operator's JSON (`StateReferencing.literalReferences`), and an entry in a property that
    * cannot hold a loop variable is an error (`referencesInNoLoopVariableProperties`). Outside
    * every block a string such as "$AAPL" stays a literal, and a typed placeholder (the user wrote
    * "$n" for an Int), which nothing would bind, is an error; it stays in the sidecar, so a
    * recompile reports it too.
    */
  def normalizeStateReferences(logicalOp: LogicalOp, plan: LogicalPlan): Option[Throwable] =
    if (plan.operatorsInsideLoopBlocks.contains(logicalOp.operatorIdentifier)) {
      logicalOp.stateReferences =
        literalReferences(objectMapper.valueToTree[ObjectNode](logicalOp)) ++
          logicalOp.stateReferences
      referencesInNoLoopVariableProperties(logicalOp)
        .orElse(inputsAheadOfLoopState(logicalOp, plan))
    } else {
      Option.when(logicalOp.stateReferences.nonEmpty) {
        new IllegalArgumentException(
          s"${logicalOp.operatorInfo.userFriendlyName} refers to loop variables " +
            s"(${formatReferences(logicalOp.stateReferences)}), but is not inside a loop block"
        )
      }
    }

  /**
    * The loop state writes a loop variable into the operator's setting only once the workflow runs,
    * but a property marked `NoLoopVariable` -- the name or type of an output column, or what an
    * input is partitioned on -- has been built into the plan by then: from the placeholder. A
    * Projection alias "$a" would output a column named "$a", null in every row; a SortPartitions
    * domain would stay 0 to 0. A reference there is an error instead.
    */
  private def referencesInNoLoopVariableProperties(logicalOp: LogicalOp): Option[Throwable] = {
    val references = noLoopVariableReferences(logicalOp)
    Option.when(references.nonEmpty) {
      val those = if (references.size == 1) "that property" else "those properties"
      new IllegalArgumentException(
        s"${logicalOp.operatorInfo.userFriendlyName} cannot refer to loop variables " +
          s"(${formatReferences(references)}): its output schema or partitioning is built from " +
          s"$those when the workflow is compiled, before the loop runs"
      )
    }
  }

  /**
    * The first tuple fails on a loop variable its state has not written yet, and the states of
    * the blocks around the operator come ahead of the tuples only on links from inside all of
    * them, or from the LoopStart of the innermost. An input with any other link is an error,
    * unless the operator reads it only after an input whose links all carry the state (a join's
    * probe input).
    */
  private def inputsAheadOfLoopState(logicalOp: LogicalOp, plan: LogicalPlan): Option[Throwable] = {
    val around = plan.enclosingLoopStarts
    val mine = around(logicalOp.operatorIdentifier)
    val linksByPort = plan.getUpstreamLinks(logicalOp.operatorIdentifier).groupBy(_.toPortId)
    // A LoopStart's link carries its own block's state too.
    def carriesOnlyState(port: PortIdentity): Boolean =
      linksByPort
        .get(port)
        .exists(_.forall { link =>
          mine.subsetOf(around.getOrElse(link.fromOpId, Set.empty) + link.fromOpId)
        })
    val exposed = logicalOp.operatorInfo.inputPorts.filter { input =>
      linksByPort.contains(input.id) && !carriesOnlyState(input.id) &&
      !input.dependencies.exists(carriesOnlyState)
    }
    Option.when(logicalOp.stateReferences.nonEmpty && exposed.nonEmpty) {
      val inputs = exposed.map { input =>
        if (input.displayName.nonEmpty) s"input '${input.displayName}'"
        else s"input port ${input.id.id}"
      }
      new IllegalArgumentException(
        s"${logicalOp.operatorInfo.userFriendlyName} refers to loop variables " +
          s"(${formatReferences(logicalOp.stateReferences)}), but its ${inputs.mkString(" and ")} " +
          s"${if (exposed.size == 1) "is" else "are"} fed from outside the loop block, so " +
          "tuples from there can arrive before the loop state"
      )
    }
  }

  /**
    * A reference is bound in the executor that `ExecFactory` builds from the descriptor's JSON: the
    * state message writes the loop variable into the descriptor that executor parsed. An operator
    * whose executor runs code instead -- a UDF, or a descriptor that generates Python from its
    * properties, such as the sklearn operators -- never takes that path: its code is built before
    * the loop runs. A UDF's code and properties are the user's, and nothing binds them. In
    * generated code a typed placeholder is a value, so nothing binds it either. A String
    * property's `$name` is bound only where pyb's decoder rendered it, which
    * `PythonOperatorDescriptor` turned into a read of the loop state, `loopVariableLookup(name)`,
    * and then only if the code holds the text `$name` nowhere (where it does, the code pastes it
    * in as it is), the code reads it nowhere when the operator starts (in `open` or `__init__`,
    * `PythonOperatorDescriptor.runsAtStartup`), before the iteration's state can arrive, no
    * output column the operator adds holds the text (its schema is computed from the literal),
    * and no copy of the operator with a column of an input or another of its texts in the
    * reference's place shows it checking the text, or computing its output schemas from it, both
    * of which it does from the literal too (`PythonOperatorDescriptor.textsReadBeforeTheLoop`,
    * asked only once every input has a schema). When the generation failed there is no code to
    * read either way, and the code-generation check reports why it failed instead.
    *
    * @param physicalOps the operator's own physical operators, their schemas propagated.
    */
  def unbindableStateReferences(
      logicalOp: LogicalOp,
      physicalOps: Iterable[PhysicalOp]
  ): Option[Throwable] = {
    val codes = physicalOps.toSeq.map(_.opExecInitInfo).collect {
      case OpExecWithCode(code, language) => (code, language)
    }
    if (logicalOp.stateReferences.isEmpty || codes.isEmpty) {
      None
    } else {
      val unbound: Seq[(Iterable[String], String)] = logicalOp match {
        case generator: PythonOperatorDescriptor if codes.forall(_._2 == "python") =>
          val tree = objectMapper.valueToTree[ObjectNode](logicalOp)
          val text = textReferences(tree, logicalOp.stateReferences)
          val scripts = codes.map(_._1)
          val added = addedColumns(physicalOps)
          def whyUnbound(name: String): Option[String] = {
            val lookup = loopVariableLookup(name)
            if (scripts.exists(_.contains("$" + name))) Some(pastedIntoCode)
            else if (!scripts.exists(_.contains(lookup))) Some(unreadByCode)
            else if (scripts.exists(code => offsetsOf(code, lookup).exists(runsAtStartup(code, _))))
              Some(readAtStartup)
            else if (added.exists(_.contains("$" + name))) Some(namesOutputColumn)
            else None
          }
          val textReasons: Map[String, String] =
            if (
              scripts.exists(_.startsWith(PythonOperatorDescriptor.CodeGenerationFailureMarker))
            ) {
              Map.empty
            } else {
              val inCode = text.flatMap {
                case (pointer, name) => whyUnbound(name).map(pointer -> _)
              }
              // As the schema propagation calls it: only once every input has a schema.
              inCode ++ inputSchemasOf(physicalOps).fold(Map.empty[String, String])(
                generator.textsReadBeforeTheLoop(text -- inCode.keys, _)
              )
            }
          ((logicalOp.stateReferences -- text.keys).keys -> writtenIntoCode) +:
            Seq(
              pastedIntoCode,
              unreadByCode,
              readAtStartup,
              namesOutputColumn,
              checkedText,
              textDecidesSchema
            ).map { why =>
              textReasons.collect { case (pointer, `why`) => pointer } -> why
            }
        case _ =>
          Seq(logicalOp.stateReferences.keys -> fixedInUdf)
      }
      val operator = logicalOp.operatorInfo.userFriendlyName
      val reasons = unbound.collect {
        case (pointers, why) if pointers.nonEmpty =>
          s"$operator cannot refer to loop variables in " +
            s"${pointers.toSeq.sorted.mkString(", ")} yet: $why"
      }
      Option.when(reasons.nonEmpty)(new UnsupportedOperationException(reasons.mkString("; ")))
    }
  }

  // Why a reference of an operator whose executor runs code is not bound, as the error says it.
  private val fixedInUdf = "its code and properties are fixed before the loop runs"
  private val writtenIntoCode =
    "numeric and boolean properties are written into its generated code before the loop runs"
  private val pastedIntoCode = "its code embeds the text before the loop runs"
  private val unreadByCode = "its code does not read the text when the loop runs"
  private val readAtStartup =
    "its code reads the text when the operator starts, before the iteration's state arrives"
  private val namesOutputColumn =
    "the text names an output column, which is set before the loop runs"

  /** The input schemas of `physicalOps`, when every input port of theirs has one. */
  private def inputSchemasOf(
      physicalOps: Iterable[PhysicalOp]
  ): Option[Map[PortIdentity, Schema]] = {
    val ports = physicalOps.toSeq.flatMap(_.inputPorts.toSeq)
    val schemas = ports.collect { case (port, (_, _, Right(schema))) => port -> schema }
    Option.when(schemas.size == ports.size)(schemas.toMap)
  }

  /** The columns `physicalOps` add: on an output port of theirs, but on no input port. */
  private def addedColumns(physicalOps: Iterable[PhysicalOp]): Set[String] = {
    def columns(schemas: Iterable[(PortIdentity, Either[Throwable, Schema])]): Set[String] =
      schemas
        .collect {
          case (port, Right(schema)) if !port.internal => schema.getAttributeNames
        }
        .flatten
        .toSet
    columns(physicalOps.flatMap(_.outputPorts.map { case (port, (_, _, s)) => port -> s })) --
      columns(physicalOps.flatMap(_.inputPorts.map { case (port, (_, _, s)) => port -> s }))
  }

  /** Where `text` starts in `code`, each time it occurs. */
  private def offsetsOf(code: String, text: String): Iterator[Int] =
    Iterator.iterate(code.indexOf(text))(at => code.indexOf(text, at + 1)).takeWhile(_ >= 0)

  /** A descriptor's references as the compile errors name them: `/pointer -> $name, ...`. */
  private def formatReferences(references: Map[String, String]): String =
    references.toSeq.sorted.map { case (pointer, name) => s"$pointer -> $$$name" }.mkString(", ")

  /**
    * Pins the datasets and models `op` names, as a compile for a run does for every operator:
    * its executor names each version by the repository commit behind it, which it lists as
    * what the unit that runs it must have, and it no longer holds a binding. An operator that
    * names none is returned as it is.
    *
    * This is the only place a binding is forced. A paused execution's edited operator goes
    * through it too, so it is bound the way the rest of its plan was.
    *
    * @param repositories pins the versions; None where the compile has nothing to pin them with
    *                     ([[CompileFor.Run]])
    * @throws org.apache.commons.vfs2.FileNotFoundException if a version does not exist, or the
    *                                                       plan's user cannot read it
    * @throws ResourceParameterRefused                      if `op` names a dataset or a model
    *                                                       and nothing pins them
    */
  def bindResources(op: PhysicalOp, repositories: Option[RepositoryVersionResolver]): PhysicalOp =
    op.resourceBinding.fold(op) { binding =>
      val bound = binding.bind(repositories.getOrElse(throw new ResourceParameterRefused))
      op.copy(
        opExecInitInfo = bound.opExecInitInfo,
        repositoryMounts =
          Option.when(bound.mountLocators.nonEmpty)(RepositoryMounts(bound.mountLocators)),
        resourceBinding = None
      )
    }

  private def collectOutputSchemaFromPhysicalPlan(
      physicalPlan: PhysicalPlan,
      errorList: ArrayBuffer[(OperatorIdentity, Throwable)]
  ): Map[OperatorIdentity, Map[PortIdentity, Option[Schema]]] = {

    // Collect output schemas per physical operator
    val physicalOutputSchemas =
      physicalPlan.operators.map { physicalOp =>
        val portSchemas = physicalOp.outputPorts.values
          .filterNot(_._1.id.internal)
          .map {
            case (port, _, schema) =>
              schema match {
                case Left(err) =>
                  errorList.append((physicalOp.id.logicalOpId, err))
                  port.id -> None
                case Right(validSchema) =>
                  port.id -> Some(validSchema)
              }
          }
          .toMap
        physicalOp.id -> portSchemas
      }

    // Group by logical operator ID and merge port schemas
    physicalOutputSchemas
      .groupBy(_._1.logicalOpId)
      .view
      .mapValues { list =>
        list.flatMap(_._2).toMap
      }
      .toMap
  }

}

case class WorkflowCompilationResult(
    physicalPlan: Option[PhysicalPlan], // if physicalPlan is None, compilation failed
    operatorIdToOutputSchemas: Map[OperatorIdentity, Map[PortIdentity, Option[Schema]]],
    operatorIdToError: Map[OperatorIdentity, WorkflowFatalError],
    outputPortsNeedingStorage: Set[GlobalPortIdentity]
)

/**
  * The workflow compiler, which the workflow-compiling-service runs for both of its compiles: of
  * a workflow while it is edited, and of a workflow to make the plan of a run ([[PlanToRun]]).
  * What a compile is for ([[CompileFor]]) decides what becomes of the errors of the workflow's
  * operators and what is looked up for the plan.
  *
  * `outputPortsNeedingStorage` is always computed — the editing-path caller simply ignores it —
  * keeping both paths on one code path.
  *
  * @param context the workflow and execution the compiler makes plans for: their ids stamp
  *                every operator
  */
class WorkflowCompiler(context: WorkflowContext, purpose: CompileFor) extends LazyLogging {

  /**
    * Pins what the operators of `plan` name, as [[bindResources]] does, each operator by itself,
    * so that every operator's binding error is found. An operator's own error leaves it as it
    * was and is appended to `errors`: a version that does not exist or that the plan's user may
    * not read, or that it names a dataset or a model where nothing pins them.
    */
  private def bindPlanResources(
      plan: PhysicalPlan,
      repositories: Option[RepositoryVersionResolver],
      errors: ArrayBuffer[(OperatorIdentity, Throwable)]
  ): PhysicalPlan =
    plan.operators
      .filter(_.resourceBinding.isDefined)
      .foldLeft(plan) { (boundPlan, op) =>
        Try(bindResources(op, repositories)) match {
          case Success(bound) => boundPlan.setOperator(bound)
          case Failure(own @ (_: FileNotFoundException | _: ResourceParameterRefused)) =>
            errors.append((op.id.logicalOpId, own))
            boundPlan
          case Failure(other) => throw other
        }
      }

  /**
    * Binds every operator of `plan` that runs Python to the environment version it runs in and
    * the builds of that version ([[PythonEnvironmentResolver]]). Every node of a computing unit
    * makes the environments of the workers it runs ready, so an operator goes where it would
    * without one, but for an operator whose version runs its GPU build: it runs on the nodes
    * with a GPU. What operators ask for alike is bound once, so the plan holds one version for
    * it.
    *
    * What cannot be bound is the error of every operator that asks for it: each is left as it
    * was, and its error appended to `errors`.
    */
  private def bindPlanEnvironments(
      plan: PhysicalPlan,
      environments: PythonEnvironmentResolver,
      errors: ArrayBuffer[(OperatorIdentity, Throwable)]
  ): PhysicalPlan = {
    val bound = mutable.Map.empty[PythonEnvironmentRef.Requested, Try[BoundEnvironment]]
    plan.operators.foldLeft(plan) { (boundPlan, op) =>
      op.pythonEnvironment match {
        case requested: PythonEnvironmentRef.Requested if op.isPythonBased =>
          bound.getOrElseUpdate(requested, Try(environments.resolve(requested))) match {
            case Success(environment) =>
              boundPlan.setOperator(
                op.copy(
                  pythonEnvironment = PythonEnvironmentRef.Bound(environment, requested),
                  locationPreference =
                    if (environments.onGpu(environment)) Some(OnRole("gpu"))
                    else op.locationPreference
                )
              )
            case Failure(error: PythonEnvironmentNotResolved) =>
              errors.append((op.id.logicalOpId, error))
              boundPlan
            case Failure(other) => throw other
          }
        case _ => boundPlan
      }
    }
  }

  /**
    * Names where each output port of `plan` is stored when the run stores it, in the run's
    * warehouse. Every port of every operator is named: which of them a run stores, for its user
    * to view or for a later region to read, is decided when the run is scheduled, and whatever
    * runs the plan stores a port where the plan says.
    *
    * An operator whose id cannot be part of a location is left as it was, and its error
    * appended to `errors`.
    */
  private def locateOutputPorts(
      plan: PhysicalPlan,
      errors: ArrayBuffer[(OperatorIdentity, Throwable)]
  ): PhysicalPlan =
    plan.operators.foldLeft(plan) { (locatedPlan, op) =>
      Try(op.withStorageLocations(context.warehouse)) match {
        case Success(located) => locatedPlan.setOperator(located)
        case Failure(error @ (_: IllegalArgumentException | _: URISyntaxException)) =>
          errors.append(
            (
              op.id.logicalOpId,
              new IllegalArgumentException(
                "The operator's id cannot name where its results are stored: " + error.getMessage,
                error
              )
            )
          )
          locatedPlan
        case Failure(other) => throw other
      }
    }

  /**
    * Fails a compile for a run with `errors`, as a [[WorkflowCompilationFailed]] holds them: each
    * operator's first, in the order of `logicalPlan`, an operator before those downstream of it.
    */
  private def failWith(
      logicalPlan: LogicalPlan,
      errors: ArrayBuffer[(OperatorIdentity, Throwable)]
  ): Nothing = {
    val position = logicalPlan.getTopologicalOpIds.asScala.zipWithIndex.toMap
    val operatorErrors = convertErrorListToWorkflowFatalErrorMap(logger, errors.toList).toSeq
      .sortBy { case (operator, _) => (position.getOrElse(operator, Int.MaxValue), operator.id) }
    val failure = new WorkflowCompilationFailed(VectorMap.from(operatorErrors))
    val (firstListed, _) = operatorErrors.head
    errors
      .collectFirst { case (operator, error) if operator == firstListed => error }
      .foreach(cause => failure.initCause(cause))
    throw failure
  }

  /**
    * Expands the logical plan to a physical plan, each physical operator with what its logical
    * operator reads from outside the run (`inputs`). An operator's error is appended to
    * `errors`, and the expansion goes on with the operators after it.
    * @return the expanded physical plan and a set of output ports that need storage
    */
  private def expandLogicalPlan(
      logicalPlan: LogicalPlan,
      inputs: Map[OperatorIdentity, OperatorInputs],
      logicalOpsToViewResult: List[String],
      errors: ArrayBuffer[(OperatorIdentity, Throwable)]
  ): (PhysicalPlan, Set[GlobalPortIdentity]) = {
    val terminalLogicalOps = logicalPlan.getTerminalOperatorIds
    val logicalOpsNeedingStorage =
      (terminalLogicalOps ++ logicalOpsToViewResult.map(OperatorIdentity(_))).toSet
    var physicalPlan = PhysicalPlan(operators = Set.empty, links = Set.empty)
    val outputPortsNeedingStorage: mutable.HashSet[GlobalPortIdentity] = mutable.HashSet()

    logicalPlan.getTopologicalOpIds.asScala.foreach { logicalOpId =>
      def report(error: Throwable): Unit = errors.append((logicalOpId, error))
      Try {
        val logicalOp = logicalPlan.getOperator(logicalOpId)
        val givenLinks = logicalPlan.getUpstreamLinks(logicalOp.operatorIdentifier)
        val upstreamLinks = givenLinks.distinct

        // A link given twice is still one link; expanded twice, each port it joins would list it
        // twice, and a plan to run lists each link once.
        givenLinks.diff(upstreamLinks).headOption.foreach { link =>
          report(
            new IllegalArgumentException(
              s"The link from output port ${link.fromPortId.id} of operator ${link.fromOpId.id} " +
                s"to input port ${link.toPortId.id} of operator ${link.toOpId.id} is given more " +
                "than once"
            )
          )
        }
        // Before the physical plan: the descriptor serializes its sidecar into its descString.
        normalizeStateReferences(logicalOp, logicalPlan).foreach(report)
        val read = inputs.getOrElse(logicalOpId, OperatorInputs.defaultInstance)
        val subPlan =
          logicalOp.getPhysicalPlan(context.workflowId, context.executionId, read)
        subPlan
          .topologicalIterator()
          .map(subPlan.getOperator)
          .foreach({ physicalOp =>
            {
              // An input port can wait only for input ports of its own operator: the engine would
              // wait forever for one the operator does not have. A UDF's ports are the user's to
              // set.
              for {
                (port, _, _) <- physicalOp.inputPorts.values
                dependee <- port.dependencies.find(!physicalOp.inputPorts.contains(_))
              } {
                report(
                  new IllegalArgumentException(
                    s"Input port ${port.id.id} of ${logicalOp.operatorInfo.userFriendlyName} " +
                      s"depends on input port ${dependee.id}, which the operator does not have"
                  )
                )
              }

              val externalLinks = upstreamLinks
                .filter(link => physicalOp.inputPorts.contains(link.toPortId))
                .flatMap { link =>
                  physicalPlan
                    .getPhysicalOpsOfLogicalOp(link.fromOpId)
                    .find(_.outputPorts.contains(link.fromPortId))
                    .map(fromOp =>
                      PhysicalLink(fromOp.id, link.fromPortId, physicalOp.id, link.toPortId)
                    )
                }

              val internalLinks = subPlan.getUpstreamPhysicalLinks(physicalOp.id)

              // Add the operator to the physical plan
              physicalPlan = physicalPlan.addOperator(physicalOp.withInputs(read).propagateSchema())

              // Add all the links to the physical plan
              physicalPlan = (externalLinks ++ internalLinks)
                .foldLeft(physicalPlan) { (plan, link) => plan.addLink(link) }
            }
          })
        // The operator's own physical operators, their schemas propagated: a reference may name
        // a column they add.
        val physicalOps = subPlan.topologicalIterator().map(physicalPlan.getOperator).toList
        // Before the code-generation check below: the first error per operator is reported, and
        // code generated from a placeholder may fail on it with a less specific message.
        unbindableStateReferences(logicalOp, physicalOps).foreach(report)

        // **Check for Python-based operator errors during code generation**
        physicalOps.filter(_.isPythonBased).foreach { physicalOp =>
          val code = physicalOp.getCode
          // A failed generation leaves the marker at the very start of the code; everything after
          // it, across all lines, is the failure message.
          val marker = PythonOperatorDescriptor.CodeGenerationFailureMarker
          if (code.startsWith(marker)) {
            val errorMessage = code.drop(marker.length).trim
            report(new RuntimeException(s"Operator is not configured properly: $errorMessage"))
          }
        }

        // convert logical operators needing storage to output ports needing storage
        subPlan
          .topologicalIterator()
          .filter(opId => logicalOpsNeedingStorage.contains(opId.logicalOpId))
          .map(physicalPlan.getOperator)
          .foreach { physicalOp =>
            physicalOp.outputPorts
              .filterNot(_._1.internal)
              .foreach {
                case (outputPortId, _) =>
                  outputPortsNeedingStorage += GlobalPortIdentity(
                    opId = physicalOp.id,
                    portId = outputPortId
                  )
              }
          }
      }.failed.foreach(report)
    }
    (physicalPlan, outputPortsNeedingStorage.toSet)
  }

  /**
    * Compiles a workflow to a physical plan, along with the schema propagation result and
    * errors (if any).
    *
    * @param logicalPlanPojo the POJO parsed from the workflow string provided by the user
    * @return WorkflowCompilationResult, containing the physical plan, output schemas per op, errors
    *         per op, and the output ports that need storage
    * @throws WorkflowCompilationFailed if the compile is for a run and an operator has an error
    */
  def compile(logicalPlanPojo: LogicalPlanPojo): WorkflowCompilationResult = {
    // Every step below appends an operator's error here and goes on with the other operators, so
    // that a compile finds them all: for editing it returns them, for a run it throws them
    // together.
    val errors = new ArrayBuffer[(OperatorIdentity, Throwable)]()

    // 1. convert the pojo to logical plan
    val logicalPlan: LogicalPlan = LogicalPlan(logicalPlanPojo)

    // 2. find what each operator reads from outside the run (see InputBinder)
    val inputs = new InputBinder(purpose, errors).inputsOf(logicalPlan)

    // 3. expand the logical plan to the physical plan, and get the output ports that need storage
    val (expandedPlan, outputPortsNeedingStorage) =
      expandLogicalPlan(logicalPlan, inputs, logicalPlanPojo.opsToViewResult, errors)

    // 4. collect the output schema for each logical op
    // even if an error is encountered during logical => physical expansion, we still want to
    // collect the output schemas of the remaining no-error operators. Schema-propagation failures
    // are errors of their operators too (e.g. a Projection on a missing column, which would
    // otherwise be launched and only fail at runtime).
    val opIdToOutputSchema = collectOutputSchemaFromPhysicalPlan(expandedPlan, errors)

    val physicalPlan = purpose match {
      case _: CompileFor.Editing =>
        // The editing path leaves the bindings alone.
        expandedPlan
      case run: CompileFor.Run =>
        if (errors.nonEmpty) failWith(logicalPlan, errors)
        // 5. a plan made to run binds its Python operators to environment versions, pins
        // their datasets and models and names where its output ports are stored, last, once the
        // plan is otherwise valid.
        val boundPlan = locateOutputPorts(
          bindPlanResources(
            bindPlanEnvironments(expandedPlan, run.environments, errors),
            run.repositories,
            errors
          ),
          errors
        )
        if (errors.nonEmpty) failWith(logicalPlan, errors)
        boundPlan
    }

    WorkflowCompilationResult(
      physicalPlan = if (errors.nonEmpty) None else Some(physicalPlan),
      operatorIdToOutputSchemas = opIdToOutputSchema,
      // map each error from OpId to WorkflowFatalError, and report them via logger
      operatorIdToError = convertErrorListToWorkflowFatalErrorMap(logger, errors.toList),
      outputPortsNeedingStorage = outputPortsNeedingStorage
    )
  }
}
