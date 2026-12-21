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

import io.dropwizard.testing.junit5.ResourceExtension
import jakarta.ws.rs.client.Entity
import jakarta.ws.rs.core.{MediaType, Response}
import org.apache.texera.amber.core.workflow.PortIdentity
import org.apache.texera.amber.operator.StandaloneHelpers
import org.apache.texera.amber.operator.distinct.DistinctOpDesc
import org.apache.texera.amber.operator.limit.LimitOpDesc
import org.apache.texera.amber.operator.reservoirsampling.ReservoirSamplingOpDesc
import org.apache.texera.amber.operator.source.scan.csv.CSVScanSourceOpDesc
import org.apache.texera.amber.util.JSONUtils.objectMapper
import org.apache.texera.common.compiler.WorkflowOf
import org.apache.texera.common.compiler.model.{LogicalLink, LogicalPlanPojo}
import org.apache.texera.dao.StatementRecorder
import org.apache.texera.dao.jooq.generated.tables.pojos.User
import org.assertj.core.api.Assertions.assertThat
import org.scalatest.BeforeAndAfterAll
import org.scalatest.flatspec.AnyFlatSpec

/**
  * Resource-layer tests for `/workflow-to-python`. Owns only what the REST
  * envelope adds on top of the translation itself: HTTP status, the
  * `@JsonTypeInfo` discriminator the frontend routes on, and the JSON shape
  * the resource expects on the wire.
  *
  * What the translator does with a plan is asserted in
  * `WorkflowToPythonTranslatorSpec`, and what an operator emits in its own
  * spec, so a regression lands where it belongs.
  */
class WorkflowToPythonResourceSpec
    extends AnyFlatSpec
    with BeforeAndAfterAll
    with LoggedInResourceFixture {

  private val resources: ResourceExtension = resourcesFor(new WorkflowToPythonResource())
  private var recorder: StatementRecorder = _

  override protected def beforeAll(): Unit = {
    initializeDBAndReplaceDSLContext()
    recorder = StatementRecorder.installOn(getDSLContext)
    insertUsersAndPrivateDataset()
    resources.before()
  }

  override protected def afterAll(): Unit = {
    resources.after()
    shutdownDB()
  }

  private def distinctOp(id: String): DistinctOpDesc = {
    val op = new DistinctOpDesc()
    op.setOperatorId(id)
    op
  }

  private def limitOp(id: String, rows: Int): LimitOpDesc = {
    val op = new LimitOpDesc()
    op.setOperatorId(id)
    op.limit = rows
    op
  }

  // The workflow whose plan is `pojo`, as the editor sends it.
  private def workflowJson(pojo: LogicalPlanPojo): String =
    objectMapper.writeValueAsString(WorkflowOf.json(workflowOf(pojo)))

  private def postExport(pojo: LogicalPlanPojo, as: User = owner): Response =
    resources
      .target("/workflow-to-python")
      .request(MediaType.APPLICATION_JSON)
      .header("Authorization", bearerTokenOf(as))
      .post(Entity.json(workflowJson(pojo)))

  private def csvScanPlan(fileName: String): LogicalPlanPojo = {
    val scan = new CSVScanSourceOpDesc()
    scan.setOperatorId("scan")
    scan.fileName = Some(fileName)
    scan.customDelimiter = Some(",")
    scan.hasHeader = true
    LogicalPlanPojo(
      operators = List(scan),
      links = List.empty,
      opsToViewResult = List.empty,
      opsToReuseResult = List.empty
    )
  }

  private def exportedCodeOf(response: Response): String = {
    assertThat(response.getStatus).isEqualTo(200)
    val parsed = objectMapper.readValue(
      response.readEntity(classOf[String]),
      classOf[WorkflowToPythonResponse]
    )
    assert(parsed.isInstanceOf[WorkflowToPythonSuccess], s"export failed: $parsed")
    parsed.asInstanceOf[WorkflowToPythonSuccess].pythonCode
  }

  private def chainOf(from: DistinctOpDesc, to: LimitOpDesc): LogicalPlanPojo =
    LogicalPlanPojo(
      operators = List(from, to),
      links = List(
        LogicalLink(
          from.operatorIdentifier,
          PortIdentity(0),
          to.operatorIdentifier,
          PortIdentity(0)
        )
      ),
      opsToViewResult = List.empty,
      opsToReuseResult = List.empty
    )

  "POST /workflow-to-python" should "return HTTP 200 for a well-formed workflow" in {
    val response = postExport(chainOf(distinctOp("distinct"), limitOp("limit", 5)))
    assertThat(response.getStatus).isEqualTo(200)
  }

  // A source can only read its schema from a resolved URI, so the export compiles the workflow
  // the way the editor does. A file that cannot be read, which is what an unfinished workflow
  // has, must not cost the user the export: the failure is collected and the script is still
  // built.
  it should "still export a workflow whose scan source names a file that cannot be read" in {
    val scan = new CSVScanSourceOpDesc()
    scan.setOperatorId("scan")
    scan.fileName = Some(s"$privateVersionPath/never-written.csv")
    scan.customDelimiter = Some(",")
    scan.hasHeader = true

    val limit = limitOp("limit", 5)
    val response = postExport(
      LogicalPlanPojo(
        operators = List(scan, limit),
        links = List(
          LogicalLink(
            scan.operatorIdentifier,
            PortIdentity(0),
            limit.operatorIdentifier,
            PortIdentity(0)
          )
        ),
        opsToViewResult = List.empty,
        opsToReuseResult = List.empty
      )
    )

    assertThat(response.getStatus).isEqualTo(200)
    val parsed =
      objectMapper.readValue(
        response.readEntity(classOf[String]),
        classOf[WorkflowToPythonResponse]
      )
    assert(parsed.isInstanceOf[WorkflowToPythonSuccess], s"export failed: $parsed")
  }

  it should "tag the body with type=success and carry the script the plan translates to" in {
    // The @JsonTypeInfo on WorkflowToPythonResponse writes a `type` field. Both
    // polymorphic deserialization and a raw-JSON `type == "success"` check need
    // to hold, so the frontend can branch without depending on Scala class
    // names.
    val response = postExport(chainOf(distinctOp("distinct"), limitOp("limit", 5)))
    val body = response.readEntity(classOf[String])

    val node = objectMapper.readTree(body)
    assert(
      node.has("type") && node.get("type").asText() == "success",
      s"expected type:success discriminator, got $body"
    )

    val parsed = objectMapper.readValue(body, classOf[WorkflowToPythonResponse])
    assert(parsed.isInstanceOf[WorkflowToPythonSuccess])
    val code = parsed.asInstanceOf[WorkflowToPythonSuccess].pythonCode
    // Both operators of the chain, and the import every script carries: enough
    // to show the payload is the translated plan rather than an empty string.
    assert(code.contains("import pandas as pd"))
    assert(code.contains("_texera_key_codes"))
    assert(code.contains("head(5)"))
  }

  private def exported(pojo: LogicalPlanPojo): WorkflowToPythonSuccess =
    objectMapper
      .readValue(postExport(pojo).readEntity(classOf[String]), classOf[WorkflowToPythonResponse])
      .asInstanceOf[WorkflowToPythonSuccess]

  it should "import the helpers from texera-helpers and hand that module over with the script" in {
    val sample = new ReservoirSamplingOpDesc()
    sample.setOperatorId("sample")
    sample.k = 5
    val success = exported(LogicalPlanPojo(List(sample), List.empty, List.empty, List.empty))
    assert(success.pythonCode.contains("from texera_helpers import _TexeraJavaRandom"))
    assert(!success.pythonCode.contains("class _TexeraJavaRandom"))
    assert(success.helpersModule.contains(StandaloneHelpers.helpersModule))
  }

  it should "hand over no module with a script that imports nothing from it" in {
    val limit = limitOp("limit", 5)
    val success = exported(LogicalPlanPojo(List(limit), List.empty, List.empty, List.empty))
    assert(!success.pythonCode.contains("texera_helpers"))
    assert(success.helpersModule.isEmpty)
  }

  it should "name each input the script reads under a new name" in {
    val scan = new CSVScanSourceOpDesc()
    scan.setOperatorId("scan")
    scan.fileName = Some(s"$privateVersionPath/Script.py")
    val success = exported(LogicalPlanPojo(List(scan), List.empty, List.empty, List.empty))
    assert(success.renamedSources == Seq(RenamedSource("Script.py", "Script-2.py")))
  }

  it should "name no input when none is renamed" in {
    val limit = limitOp("limit", 5)
    val success = exported(LogicalPlanPojo(List(limit), List.empty, List.empty, List.empty))
    assert(success.renamedSources.isEmpty)
  }

  it should "return a failure body rather than HTTP 500 when the workflow cannot be read" in {
    // A read into an operation the workflow does not carry: the compiler refuses
    // the workflow, and the resource has to answer with a reason rather than a
    // stack trace the frontend cannot render.
    val distinct = distinctOp("distinct")
    val absent = limitOp("absent", 5)
    val response = postExport(
      LogicalPlanPojo(
        operators = List(distinct),
        links = List(
          LogicalLink(
            distinct.operatorIdentifier,
            PortIdentity(0),
            absent.operatorIdentifier,
            PortIdentity(0)
          )
        ),
        opsToViewResult = List.empty,
        opsToReuseResult = List.empty
      )
    )

    assertThat(response.getStatus).isEqualTo(200)
    val node = objectMapper.readTree(response.readEntity(classOf[String]))
    assertThat(node.get("type").asText()).isEqualTo("failure")
    assertThat(node.has("errorMessage")).isTrue
  }

  it should "answer 401 to a request that carries no logged-in user" in {
    val response = resources
      .target("/workflow-to-python")
      .request(MediaType.APPLICATION_JSON)
      .post(
        Entity.json(workflowJson(chainOf(distinctOp("distinct"), limitOp("limit", 5))))
      )
    assertThat(response.getStatus).isEqualTo(401)
  }

  it should "answer why, and no script, for a workflow that reads a version the user may not read" in {
    val response = postExport(csvScanPlan(s"$privateVersionPath/table.csv"), as = otherUser)

    assertThat(response.getStatus).isEqualTo(200)
    val body = response.readEntity(classOf[String])
    assert(
      objectMapper.readValue(body, classOf[WorkflowToPythonResponse]) ==
        WorkflowToPythonFailure(notReadable("scan", "setting:fileName", privateDatasetDid)),
      body
    )
    assert(!body.contains(privateDatasetUriPrefix), body)
    assert(!body.contains(privateDatasetDigest), body)
  }

  it should "read the site's settings once for an export, as the editing compile does" in {
    // The export infers a CSV scan's schema under the site's column limit, which its compile
    // reads for the plan.
    val statements = recorder.record {
      exportedCodeOf(postExport(csvScanPlan(s"$privateVersionPath/t.csv")))
    }

    assert(
      statements.count(statement =>
        statement.verb == "SELECT" && statement.sql.contains("site_settings")
      ) == 1
    )
  }
}
