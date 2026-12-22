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

import com.google.protobuf.timestamp.Timestamp
import com.typesafe.scalalogging.LazyLogging
import io.dropwizard.auth.Auth
import jakarta.annotation.security.RolesAllowed
import jakarta.ws.rs.core.MediaType
import jakarta.ws.rs.{BadRequestException, Consumes, POST, Path, Produces}
import org.apache.texera.amber.core.storage.{FileResolver, ResultTableResolver}
import org.apache.texera.amber.core.tuple.Attribute
import org.apache.texera.amber.core.virtualidentity.{OperatorIdentity, WorkflowIdentity}
import org.apache.texera.amber.core.workflow.WorkflowContext
import org.apache.texera.amber.core.workflowruntimestate.FatalErrorType.COMPILATION_ERROR
import org.apache.texera.amber.core.workflowruntimestate.WorkflowFatalError
import org.apache.texera.auth.SessionUser
import org.apache.texera.common.compiler.workflow.WorkflowContent
import org.apache.texera.common.compiler.{
  CompileFor,
  CompileSettings,
  WorkflowCompiler,
  WorkflowRefused,
  WorkflowToPlan
}

import java.time.Instant
import scala.jdk.CollectionConverters.ListHasAsScala

/**
  * What the editor is told of a workflow it compiles.
  *
  * @param resultSchemas  the columns of each result, by the result's id; None where they cannot be
  *                       known, as when the operation that makes it, or one upstream of it, has
  *                       an error. A result of a disabled operation is not listed.
  * @param operatorErrors why each operation that does not compile does not, by the operation's id:
  *                       its operator's error, or why it cannot be made an operator, as when it
  *                       reads a version its user may not read
  */
case class WorkflowCompilationResponse(
    resultSchemas: Map[String, Option[List[Attribute]]],
    operatorErrors: Map[String, WorkflowFatalError]
)

@Consumes(Array(MediaType.APPLICATION_JSON))
@Produces(Array(MediaType.APPLICATION_JSON))
@RolesAllowed(Array("REGULAR", "ADMIN"))
@Path("/compile")
class WorkflowCompilationResource extends LazyLogging {

  /**
    * Compiles `workflow` for editing: an operation's error is answered, never thrown, and no plan
    * to run is made, so no file is located and no dataset or model version pinned.
    *
    * @throws BadRequestException if the workflow breaks a rule of its shape
    *                             ([[WorkflowToPlan.forEditing]])
    */
  @POST
  @Path("")
  def compileWorkflow(
      workflow: WorkflowContent,
      @Auth user: SessionUser
  ): WorkflowCompilationResponse = {
    val (plan, problems) =
      try {
        WorkflowToPlan.forEditing(
          workflow,
          FileResolver.versionPathsFor(user.getUid),
          ResultTableResolver.forUser(user.getUid)
        )
      } catch { case refused: WorkflowRefused => throw new BadRequestException(refused.getMessage) }
    // A placeholder context: compiling for the editor needs no workflow of the catalog's.
    val compiled = new WorkflowCompiler(
      new WorkflowContext(workflowId = WorkflowIdentity(0)),
      CompileFor.Editing(FileResolver.forUser(user.getUid), CompileSettings.fromSiteSettings())
    ).compile(plan)
    val compiledOperators = plan.operators.map(_.operatorIdentifier.id).toSet
    WorkflowCompilationResponse(
      resultSchemas = workflow.getResults.asScala
        .filter(result =>
          compiledOperators(result.getOperation) || problems.contains(result.getOperation)
        )
        .map { result =>
          // Some(null) where a schema cannot be derived, as for a scan whose file is not found.
          result.getId -> compiled.operatorIdToOutputSchemas
            .get(OperatorIdentity(result.getOperation))
            .flatMap(_.get(WorkflowToPlan.outputPortOf(result)))
            .flatMap(schema => schema.flatMap(Option(_)))
            .map(_.attributes)
        }
        .toMap,
      operatorErrors = compiled.operatorIdToError.map {
        case (operator, error) => operator.id -> error
      } ++ problems.map {
        case (operation, problem) =>
          operation -> WorkflowFatalError(
            COMPILATION_ERROR,
            Timestamp(Instant.now),
            problem,
            "",
            operation
          )
      }
    )
  }
}
