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

import com.fasterxml.jackson.databind.JsonNode
import com.fasterxml.jackson.databind.node.ObjectNode
import io.dropwizard.testing.junit5.ResourceExtension
import jakarta.ws.rs.client.Entity
import jakarta.ws.rs.core.{MediaType, Response}
import org.apache.texera.common.compiler.model.{LogicalLink, LogicalPlanPojo}
import org.apache.texera.amber.core.tuple.{Attribute, AttributeType}
import org.apache.texera.amber.core.workflow.PortIdentity
import org.apache.texera.amber.operator.LogicalOp
import org.apache.texera.amber.operator.hashJoin.{HashJoinOpDesc, JoinType}
import org.apache.texera.amber.operator.limit.LimitOpDesc
import org.apache.texera.amber.operator.source.dataset.FileListerSourceOpDesc
import org.apache.texera.amber.operator.source.fetcher.{DecodingMethod, URLFetcherOpDesc}
import org.apache.texera.amber.operator.source.scan.csv.CSVScanSourceOpDesc
import org.apache.texera.amber.operator.source.scan.file.{FileScanOpDesc, FileScanSourceOpDesc}
import org.apache.texera.amber.operator.source.scan.text.TextInputSourceOpDesc
import org.apache.texera.amber.operator.udf.UiUDFParameter
import org.apache.texera.amber.operator.udf.python.source.PythonUDFSourceOpDescV2
import org.apache.texera.amber.util.JSONUtils.objectMapper
import org.apache.texera.common.compiler.WorkflowOf
import org.apache.texera.common.compiler.WorkflowOf.resultOf
import org.apache.texera.dao.{SqlServer, StatementRecorder}
import org.apache.texera.dao.jooq.generated.tables.pojos.User
import org.assertj.core.api.Assertions.assertThat
import org.jooq.ConnectionProvider
import org.jooq.impl.DSL
import org.scalatest.BeforeAndAfterAll
import org.scalatest.flatspec.AnyFlatSpec

import java.sql.{Connection, SQLException}
import java.util.concurrent.atomic.AtomicInteger
import scala.jdk.CollectionConverters.IteratorHasAsScala

/**
  * Resource-layer tests for `/compile`. Owns only what the REST envelope
  * adds on top of compilation itself: HTTP status, the columns of each
  * result and the operations' errors it answers, and the workflow it takes.
  *
  * All compiler-behavior assertions (schema propagation, error
  * accumulation, multi-op chains) live in
  * `org.apache.texera.common.compiler.WorkflowCompilerSpec` so a regression
  * lands on the right spec.
  */
class WorkflowCompilationResourceSpec
    extends AnyFlatSpec
    with BeforeAndAfterAll
    with LoggedInResourceFixture {

  private val resources: ResourceExtension = resourcesFor(new WorkflowCompilationResource())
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

  private def csvOp(fileName: String): CSVScanSourceOpDesc = {
    val op = new CSVScanSourceOpDesc()
    op.fileName = Some(fileName)
    op.customDelimiter = Some(",")
    op.hasHeader = true
    op
  }

  // A source that needs no file, for the tests that are about the envelope only.
  private def textOp(text: String): TextInputSourceOpDesc = {
    val op = new TextInputSourceOpDesc()
    op.textInput = text
    op
  }

  private def limitOp(rows: Int): LimitOpDesc = {
    val op = new LimitOpDesc()
    op.limit = rows
    op
  }

  // Scans a whole file as one value, so compiling it resolves the name without reading the file.
  private def wholeFileScanOp(fileName: String): FileScanSourceOpDesc = {
    val op = new FileScanSourceOpDesc()
    op.fileName = Some(fileName)
    op
  }

  private def planOf(operator: LogicalOp): LogicalPlanPojo =
    LogicalPlanPojo(
      operators = List(operator),
      links = List.empty,
      opsToViewResult = List.empty,
      opsToReuseResult = List.empty
    )

  // Two texts joined on their one column, "line".
  private def hashJoinPlan(joinType: JoinType): (HashJoinOpDesc[String], LogicalPlanPojo) = {
    val left = textOp("north\nsouth")
    val right = textOp("south\neast")
    val join = new HashJoinOpDesc[String]()
    join.buildAttributeName = "line"
    join.probeAttributeName = "line"
    join.joinType = joinType
    val plan = LogicalPlanPojo(
      operators = List(left, right, join),
      links = List(
        LogicalLink(
          left.operatorIdentifier,
          PortIdentity(0),
          join.operatorIdentifier,
          PortIdentity(0)
        ),
        LogicalLink(
          right.operatorIdentifier,
          PortIdentity(0),
          join.operatorIdentifier,
          PortIdentity(1)
        )
      ),
      opsToViewResult = List.empty,
      opsToReuseResult = List.empty
    )
    (join, plan)
  }

  // The workflow whose plan is `pojo`, as the editor sends it.
  private def workflowJson(pojo: LogicalPlanPojo): ObjectNode =
    WorkflowOf.json(workflowOf(pojo))

  private def postCompile(pojo: LogicalPlanPojo, as: User = owner): Response =
    postCompileJson(objectMapper.writeValueAsString(workflowJson(pojo)), as)

  /** The answer to a compile, which must be a 200. */
  private def answerOf(response: Response): JsonNode = {
    val body = response.readEntity(classOf[String])
    assert(response.getStatus == 200, body)
    objectMapper.readTree(body)
  }

  private def postCompileJson(json: String, as: User = owner): Response =
    resources
      .target("/compile")
      .request(MediaType.APPLICATION_JSON)
      .header("Authorization", bearerTokenOf(as))
      .post(Entity.json(json))

  "POST /compile" should "return HTTP 200 for a well-formed workflow" in {
    val text = textOp("north\nsouth")
    val limit = limitOp(1)
    val response = postCompile(
      LogicalPlanPojo(
        operators = List(text, limit),
        links = List(
          LogicalLink(
            text.operatorIdentifier,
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
  }

  it should "answer the columns of each result, and no error, for a workflow that compiles" in {
    val text = textOp("north\nsouth")
    val limit = limitOp(1)
    val response = postCompile(
      LogicalPlanPojo(
        operators = List(text, limit),
        links = List(
          LogicalLink(
            text.operatorIdentifier,
            PortIdentity(0),
            limit.operatorIdentifier,
            PortIdentity(0)
          )
        ),
        opsToViewResult = List.empty,
        opsToReuseResult = List.empty
      )
    )

    val answer = answerOf(response)
    assert(answer.fieldNames().asScala.toSet == Set("resultSchemas", "operatorErrors"), answer)
    assert(answer.get("operatorErrors").isEmpty, answer)
    val schemas = answer.get("resultSchemas")
    assert(schemas.size() == 2, answer)
    Seq(text, limit).foreach { op =>
      val columns = schemas.get(resultOf(op.operatorIdentifier.id))
      assert(columns.size() == 1 && columns.get(0).get("attributeName").asText() == "line", answer)
    }
  }

  it should "answer 400, with why, to a workflow that breaks a rule of its shape" in {
    val workflow = workflowJson(planOf(textOp("north\nsouth")))
    workflow.withArray("results").removeAll()

    val response = postCompileJson(objectMapper.writeValueAsString(workflow))
    val body = response.readEntity(classOf[String])

    assertThat(response.getStatus).isEqualTo(400)
    assert(body.contains("makes no result"), body)
  }

  it should "list no result of a disabled operation" in {
    val text = textOp("north\nsouth")
    val limit = limitOp(1)
    val workflow = workflowJson(
      LogicalPlanPojo(
        List(text, limit),
        List(
          LogicalLink(
            text.operatorIdentifier,
            PortIdentity(),
            limit.operatorIdentifier,
            PortIdentity()
          )
        ),
        List.empty,
        List.empty
      )
    )
    workflow.withArray("operations").get(1).asInstanceOf[ObjectNode].put("disabled", true)

    val answer = answerOf(postCompileJson(objectMapper.writeValueAsString(workflow)))

    assert(
      answer.get("resultSchemas").fieldNames().asScala.toSet ==
        Set(resultOf(text.operatorIdentifier.id)),
      answer
    )
  }

  it should "answer the scan's error (not HTTP 500) when its file cannot be read" in {
    // The version has no such file: the scan cannot read its columns off it.
    val response = postCompile(
      LogicalPlanPojo(
        operators = List(csvOp(s"$privateVersionPath/missing.csv")),
        links = List.empty,
        opsToViewResult = List.empty,
        opsToReuseResult = List.empty
      )
    )

    // Must not surface as HTTP 500: the error comes back as the scan's.
    assertThat(answerOf(response).get("operatorErrors").size()).isEqualTo(1)
  }

  it should "answer 401 to a request that carries no logged-in user" in {
    val response = resources
      .target("/compile")
      .request(MediaType.APPLICATION_JSON)
      .post(Entity.json(objectMapper.writeValueAsString(workflowJson(planOf(textOp("north"))))))
    assertThat(response.getStatus).isEqualTo(401)
  }

  it should "compile a scan source whose file the logged-in user can read" in {
    val scan = wholeFileScanOp(privateDatasetFilePath)
    val answer = answerOf(postCompile(planOf(scan), as = owner))

    assert(answer.get("operatorErrors").isEmpty, answer)
    assert(answer.get("resultSchemas").get(resultOf(scan.operatorIdentifier.id)).isArray, answer)
  }

  it should "answer a read of a version the user may not read as its operation's error, and compile the rest" in {
    val scan = csvOp(s"$privateVersionPath/table.csv")
    val text = textOp("north\nsouth")
    val response = postCompile(
      LogicalPlanPojo(List(scan, text), List.empty, List.empty, List.empty),
      as = otherUser
    )

    val body = response.readEntity(classOf[String])
    assertThat(response.getStatus).isEqualTo(200)
    val answer = objectMapper.readTree(body)
    val scanId = scan.operatorIdentifier.id
    assert(
      answer.get("operatorErrors").get(scanId).get("message").asText() ==
        notReadable(scanId, "setting:fileName", privateDatasetDid),
      body
    )
    assert(answer.get("resultSchemas").get(resultOf(scanId)).isNull, body)
    assert(answer.get("resultSchemas").get(resultOf(text.operatorIdentifier.id)).isArray, body)
    assert(!body.contains(privateDatasetUriPrefix))
    assert(!body.contains(privateDatasetDigest))
  }

  it should "say a version the user may not read in the same words as one that is not there" in {
    val unreadable = wholeFileScanOp(privateDatasetFilePath)
    val missing = wholeFileScanOp(s"$missingVersionPath/notes.txt")

    def errorOf(scan: FileScanSourceOpDesc): String =
      answerOf(postCompile(planOf(scan), as = otherUser))
        .get("operatorErrors")
        .get(scan.operatorIdentifier.id)
        .get("message")
        .asText()

    assert(
      errorOf(unreadable) ==
        notReadable(unreadable.operatorIdentifier.id, "setting:fileName", privateDatasetDid)
    )
    assert(
      errorOf(missing) ==
        notReadable(missing.operatorIdentifier.id, "setting:fileName", missingRid)
    )
  }

  it should "answer 500, not the scan's error, when its file cannot be looked up" in {
    // A file that does not exist, or that the user may not read, is the scan's error, for the
    // user to fix. A database that does not answer says nothing about the file: reported on the
    // scan, the outage would read as the user's mistake.
    val scan = wholeFileScanOp(privateDatasetFilePath)
    // The database answers the compile's first reads, of the path of the version the scan reads
    // and of the site's settings, and none after them.
    val answering = getDSLContext.configuration().connectionProvider()
    val reads = new AtomicInteger()
    val unreachable = getDSLContext
      .configuration()
      .derive(new ConnectionProvider {
        override def acquire(): Connection =
          if (reads.incrementAndGet() <= 2) answering.acquire()
          else throw new SQLException("database unavailable")
        override def release(connection: Connection): Unit = answering.release(connection)
      })
    SqlServer.getInstance().replaceDSLContext(DSL.using(unreachable))
    val response =
      try postCompile(planOf(scan), as = owner)
      finally SqlServer.getInstance().replaceDSLContext(getDSLContext)

    assert(reads.get() > 2, "the scan's file was not looked up")
    assertThat(response.getStatus).isEqualTo(500)
    val body = response.readEntity(classOf[String])
    assert(!body.contains("operatorErrors"), body)
    assert(!body.contains(scan.operatorIdentifier.id), body)
    // The same request compiles once the database answers again.
    assertThat(postCompile(planOf(scan), as = owner).getStatus).isEqualTo(200)
  }

  it should "answer 500, not a plan under the default settings, when the site's cannot be read" in {
    // No operator of the plan reads the database: only the site's settings are read from it.
    val response = whileDatabaseDoesNotAnswer(postCompile(planOf(textOp("north\nsouth"))))

    assertThat(response.getStatus).isEqualTo(500)
    assert(!response.readEntity(classOf[String]).contains("resultSchemas"))
    assertThat(postCompile(planOf(textOp("north\nsouth"))).getStatus).isEqualTo(200)
  }

  it should "leave the dataset version a UDF reads to the run, pinning nothing while editing" in {
    // Only a plan made to run pins a version, to its place in the file space. The edit takes
    // the version's path, which the code is given, and nothing of where the version is.
    val parameter = new UiUDFParameter
    parameter.attribute = new Attribute("DATA", AttributeType.STRING)
    parameter.inputType = "dataset"
    parameter.value = privateVersionPath
    val udf = new PythonUDFSourceOpDescV2
    udf.code = """from pytexera import *
        |
        |class GenerateOperator(UDFSourceOperator):
        |    def produce(self):
        |        yield
        |""".stripMargin
    udf.uiParameters = List(parameter)

    val answer = answerOf(postCompile(planOf(udf), as = owner))
    val body = answer.toString

    assert(answer.get("operatorErrors").isEmpty, s"an error for a version left to the run: $body")
    assert(!body.contains(privateDatasetPlacePrefix), s"the dataset's place in $body")
    assert(!body.contains(privateDatasetDigest))
  }

  it should "leave the dataset version a File Lister reads to the run, listing nothing while editing" in {
    // Only a plan made to run lists a version, by its run's bindings. The edit takes the
    // version's path and asks the storage for none of its files: the storage has no folder of
    // this version, so a listing would be the lister's error here.
    val lister = new FileListerSourceOpDesc
    lister.datasetVersionPath = privateVersionPath
    val scan = new FileScanOpDesc
    val plan = LogicalPlanPojo(
      operators = List(lister, scan),
      links = List(
        LogicalLink(
          lister.operatorIdentifier,
          PortIdentity(),
          scan.operatorIdentifier,
          PortIdentity()
        )
      ),
      opsToViewResult = List.empty,
      opsToReuseResult = List.empty
    )

    val body = answerOf(postCompile(plan, as = owner)).toString
    assert(objectMapper.readTree(body).get("operatorErrors").isEmpty, s"got $body")
    assert(!body.contains(privateDatasetPlacePrefix))
    assert(!body.contains(privateDatasetDigest))
  }

  it should "answer the error of a File Scan From Input that no File Lister is upstream of" in {
    val names = textOp("/dataset/owner@test.com/private_dataset/v1/notes.txt")
    val scan = new FileScanOpDesc
    val response = postCompile(
      LogicalPlanPojo(
        operators = List(names, scan),
        links = List(
          LogicalLink(
            names.operatorIdentifier,
            PortIdentity(),
            scan.operatorIdentifier,
            PortIdentity()
          )
        ),
        opsToViewResult = List.empty,
        opsToReuseResult = List.empty
      )
    )

    val errors = answerOf(response).get("operatorErrors")
    assert(errors.size() == 1 && errors.has(scan.operatorIdentifier.id), s"errors: $errors")
    assert(
      errors.get(scan.operatorIdentifier.id).get("message").asText() ==
        "java.lang.IllegalArgumentException: File Scan From Input reads only the files a File " +
          "Lister upstream of it lists. Link a File Lister to its input, directly or through " +
          "other operators."
    )
  }

  it should "read the site's settings once for a compile, however many operators take one" in {
    // A CSV scan's column limit is the site's: the compile reads it for the plan, not each scan
    // for itself.
    def settingsReads(plan: LogicalPlanPojo): Int =
      recorder
        .record(assertThat(postCompile(plan).getStatus).isEqualTo(200))
        .count(statement => statement.verb == "SELECT" && statement.sql.contains("site_settings"))
    val privateCsv = s"$privateVersionPath/table.csv"

    assert(
      settingsReads(
        LogicalPlanPojo(
          operators = List(csvOp(privateCsv), csvOp(privateCsv)),
          links = List.empty,
          opsToViewResult = List.empty,
          opsToReuseResult = List.empty
        )
      ) == 1
    )
    assert(settingsReads(planOf(textOp("north\nsouth"))) == 1)
  }

  it should "compile a hash join of every join type the operator offers" in {
    // The editor and the agent send the values the operator's schema lists: "left outer" and
    // the rest, not the constants' Java names.
    JoinType.values().foreach { joinType =>
      val (join, plan) = hashJoinPlan(joinType)
      val answer = answerOf(postCompile(plan))
      assert(answer.get("operatorErrors").isEmpty, s"${joinType.getJoinType}: $answer")
      assert(answer.get("resultSchemas").get(resultOf(join.operatorIdentifier.id)).isArray, answer)
    }
  }

  it should "compile a URL fetcher that keeps the content as raw bytes" in {
    val fetcher = new URLFetcherOpDesc()
    fetcher.url = "https://example.com"
    fetcher.decodingMethod = DecodingMethod.RAW_BYTES
    val response = postCompile(planOf(fetcher))
    val body = response.readEntity(classOf[String])
    assert(response.getStatus == 200, body)
    // Read as RAW_BYTES, "RAW BYTES" makes the content binary, where UTF-8 makes it a string.
    val content = objectMapper
      .readTree(body)
      .get("resultSchemas")
      .get(resultOf(fetcher.operatorIdentifier.id))
      .get(0)
    assert(content.get("attributeType").asText() == "binary", body)
  }

  it should "answer a join type the hash join does not have as the join's error" in {
    val (join, plan) = hashJoinPlan(JoinType.INNER)
    val request = workflowJson(plan)
    request.get("operations").forEach { operation =>
      if (operation.get("id").asText() == join.operatorIdentifier.id) {
        operation.get("settings").asInstanceOf[ObjectNode].put("joinType", "sideways")
      }
    }
    val answer = answerOf(postCompileJson(objectMapper.writeValueAsString(request)))
    val joinId = join.operatorIdentifier.id
    assert(
      answer
        .get("operatorErrors")
        .get(joinId)
        .get("message")
        .asText()
        .startsWith(s"Operation $joinId is no operator the compiler reads"),
      answer
    )
  }
}
