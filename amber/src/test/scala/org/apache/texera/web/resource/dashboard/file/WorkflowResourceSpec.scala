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

package org.apache.texera.web.resource.dashboard.file

import org.apache.iceberg.catalog.{Namespace, SupportsNamespaces}
import org.apache.texera.amber.core.storage.{
  DocumentFactory,
  ExecutionLogStore,
  ExecutionNamespace,
  ExecutionTables,
  IcebergCatalogInstance,
  VFSURIFactory
}
import org.apache.texera.amber.core.tuple.{AttributeType, Schema}
import org.apache.texera.amber.core.virtualidentity.{
  ExecutionIdentity,
  OperatorIdentity,
  PhysicalOpIdentity,
  WorkflowIdentity
}
import org.apache.texera.amber.core.workflow.{GlobalPortIdentity, PortIdentity}
import org.apache.texera.amber.engine.e2e.TestUtils
import org.apache.texera.amber.util.JSONUtils.objectMapper
import org.apache.texera.auth.SessionUser
import org.apache.texera.dao.{MockTexeraDB, ResourceFixtures}
import org.apache.texera.dao.jooq.generated.Tables.{
  RESOURCE,
  RESOURCE_ACCESS,
  USER,
  WORKFLOW,
  WORKFLOW_EXECUTIONS,
  WORKFLOW_USER_CLONES,
  WORKFLOW_VERSION
}
import org.apache.texera.dao.jooq.generated.enums.{DefaultViewEnum, PrivilegeEnum, UserRoleEnum}
import org.apache.texera.dao.jooq.generated.tables.daos.UserDao
import org.apache.texera.dao.jooq.generated.tables.pojos.User
import org.apache.texera.web.resource.dashboard.DashboardResource.SearchQueryParams
import org.apache.texera.web.resource.dashboard.user.workflow.WorkflowResource.CoverImageRequest
import org.apache.texera.web.resource.dashboard.user.workflow.WorkflowResource
import org.apache.texera.web.resource.dashboard.user.workflow.WorkflowResource.{
  DashboardWorkflow,
  DefaultViewRequest,
  WorkflowIDs,
  WorkflowWithPrivilege
}
import org.apache.texera.web.resource.dashboard.{DashboardResource, FulltextSearchQueryUtils}
import org.apache.texera.web.service.execution.{
  ExecutionCatalogAccess,
  ExecutionExpiry,
  RecordingCatalogAccess
}
import org.jooq.Condition
import org.jooq.impl.DSL.noCondition
import org.scalamock.scalatest.MockFactory
import org.scalatest.flatspec.AnyFlatSpec
import org.scalatest.{BeforeAndAfterAll, BeforeAndAfterEach}

import java.net.URI
import java.sql.Timestamp
import java.text.{ParseException, SimpleDateFormat}
import java.time.{Duration, OffsetDateTime, ZoneOffset}
import java.util
import java.util.Collections
import java.util.concurrent.{ConcurrentLinkedQueue, TimeUnit}
import javax.servlet.http.HttpServletRequest
import javax.ws.rs.{
  BadRequestException,
  ForbiddenException,
  NotFoundException,
  WebApplicationException
}
import scala.jdk.CollectionConverters._
import org.apache.texera.web.resource.dashboard.user.workflow.{
  WorkflowAccessResource,
  WorkflowEntry,
  WorkflowVersionResource
}

class WorkflowResourceSpec
    extends AnyFlatSpec
    with BeforeAndAfterAll
    with BeforeAndAfterEach
    with MockFactory
    with MockTexeraDB {

  // An example creation time to test Account Creation Time attribute
  private val exampleCreationTime: OffsetDateTime =
    OffsetDateTime.parse("2025-01-01T00:00:00Z")

  private val testUser: User = {
    val user = new User
    user.setUid(Integer.valueOf(1))
    user.setName("test_user")
    user.setEmail("test_user@mail.com")
    user.setRole(UserRoleEnum.ADMIN)
    user.setComment("test_comment")
    user.setAccountCreationTime(exampleCreationTime)
    user
  }

  private val testUser2: User = {
    val user = new User
    user.setUid(Integer.valueOf(2))
    user.setName("test_user2")
    user.setEmail("test_user2@mail.com")
    user.setRole(UserRoleEnum.ADMIN)
    user.setComment("test_comment2")
    user.setAccountCreationTime(exampleCreationTime)
    user
  }

  private val keywordInWorkflow1Content = "keyword_in_workflow1_content"
  private val textPhrase = "text phrases"
  private val exampleContent =
    "{\"x\":5,\"y\":\"" + keywordInWorkflow1Content + "\",\"z\":\"" + textPhrase + "\"}"

  // A workflow as a request describes it, with no id: each save of one makes a new workflow.
  private val testWorkflow1: WorkflowEntry =
    WorkflowEntry(
      name = "test_workflow1",
      description = "keyword_in_workflow_description",
      content = exampleContent
    )

  private val testWorkflow2: WorkflowEntry =
    WorkflowEntry(
      name = "test_workflow2",
      description = "another_text",
      content = "{\"x\":5,\"y\":\"example2\",\"z\":\"\"}"
    )

  private val testWorkflow3: WorkflowEntry =
    WorkflowEntry(
      name = "test_workflow3",
      description = "",
      content = "{\"x\":5,\"y\":\"example3\",\"z\":\"\"}"
    )

  private val exampleEmailAddress = "name@example.com"
  private val exampleWord1 = "Lorem"
  private val exampleWord2 = "Ipsum"

  private val testWorkflowWithSpecialCharacters: WorkflowEntry =
    WorkflowEntry(
      name = "workflow_with_special_characters",
      description = exampleWord1 + " " + exampleWord2 + " " + exampleEmailAddress,
      content = exampleContent
    )

  private val sessionUser1: SessionUser = {
    new SessionUser(testUser)
  }

  private val sessionUser2: SessionUser = {
    new SessionUser(testUser2)
  }

  /** The executions whose large binaries a delete would have deleted: none is, in this suite. */
  private val binariesDeletedFor = new ConcurrentLinkedQueue[Long]()

  /**
    * What a delete makes and drops of the executions' namespaces, in the catalog the build's
    * tests use, with what it ends of their tokens kept, as on a REST catalog.
    */
  private val catalogAccess = new RecordingCatalogAccess()

  /** An expiry whose lake calls are the stores', and which deletes no large binary. */
  private val expiry = new ExecutionExpiry(
    warehousesEnabled = false,
    deleteBinaries = eid => binariesDeletedFor.add(eid),
    access = catalogAccess
  )

  private val workflowResource: WorkflowResource = {
    new WorkflowResource(expiry)
  }

  private val dashboardResource: DashboardResource = {
    new DashboardResource()
  }

  // `FulltextSearchQueryUtils.usePgroonga` is a JVM-global `var` and amber's tests are
  // unforked, so every suite in one `test` invocation shares it. This spec must force it
  // `false` — its embedded Postgres has no pgroonga extension, and the `true` arm fails 11
  // of the search tests with `function pgroonga_condition(...) does not exist`. Capture the
  // live value in `beforeAll` right before the write, so what is put back is exactly the
  // value this suite clobbered. Capturing at construction instead would put back whatever
  // the flag held when sbt instantiated this class; under sbt today that is the same value,
  // since a suite is constructed immediately before it runs and nothing touches the flag in
  // between — but that is a property of sbt's scheduling, not of this suite, and it stops
  // holding under eager construction (a nesting `Suites`, `OneInstancePerTest`, forking).
  // The initialiser below is only so the field never holds an invented default.
  private var pgroongaBeforeWrite: Boolean = FulltextSearchQueryUtils.usePgroonga

  override protected def beforeAll(): Unit = {
    initializeDBAndReplaceDSLContext()
    pgroongaBeforeWrite = FulltextSearchQueryUtils.usePgroonga
    FulltextSearchQueryUtils.usePgroonga = false // disable pgroonga
    // add test user directly
    val userDao = new UserDao(getDSLContext.configuration())
    userDao.insert(testUser)
    userDao.insert(testUser2)
  }

  override protected def beforeEach(): Unit = {
    // Clean up environment before each test case
    // Delete all workflows, or reset the state of the `workflowResource` object
  }

  override protected def afterEach(): Unit = {
    // Clean up environment after each test case if necessary
    // delete all workflows in the database
    var workflows = workflowResource.retrieveWorkflowsBySessionUser(sessionUser1)
    workflows
      .filter(_.isOwner)
      .foreach(workflow =>
        workflowResource.deleteWorkflow(
          WorkflowIDs(List(workflow.workflow.wid)),
          sessionUser1
        )
      )

    workflows = workflowResource.retrieveWorkflowsBySessionUser(sessionUser2)
    workflows
      .filter(_.isOwner)
      .foreach(workflow =>
        workflowResource.deleteWorkflow(
          WorkflowIDs(List(workflow.workflow.wid)),
          sessionUser2
        )
      )
  }

  override protected def afterAll(): Unit = {
    // Restore before the teardown below, so this does not depend on `closeConnectionPool`
    // staying non-throwing (today it swallows any `Exception` itself).
    FulltextSearchQueryUtils.usePgroonga = pgroongaBeforeWrite
    closeConnectionPool()
  }

  private def getKeywordsArray(keywords: String*): util.ArrayList[String] = {
    val keywordsList = new util.ArrayList[String]()
    for (keyword <- keywords) {
      keywordsList.add(keyword)
    }
    keywordsList
  }

  private def insertAndAssertAccountCreation(uid: Int, ts: OffsetDateTime): Unit = {
    val userDao = new UserDao(getDSLContext.configuration())
    val u = new User
    u.setUid(Integer.valueOf(uid))
    u.setName(s"tmp_user_$uid")
    u.setRole(UserRoleEnum.REGULAR)
    u.setComment("tmp")
    u.setAccountCreationTime(ts)
    userDao.insert(u)

    try {
      val fetched = userDao.fetchOneByUid(Integer.valueOf(uid))
      assert(fetched.getAccountCreationTime != null)
      assert(fetched.getAccountCreationTime.isEqual(ts))
    } finally {
      userDao.deleteById(Integer.valueOf(uid))
    }
  }

  private def assertSameWorkflow(a: WorkflowEntry, b: DashboardWorkflow): Unit = {
    assert(a.name == b.workflow.name)
  }

  "User.accountCreationTime" should "be persisted and retrievable via UserDao" in {
    val userDao = new UserDao(getDSLContext.configuration())
    val u1 = userDao.fetchOneByUid(Integer.valueOf(1))
    val u2 = userDao.fetchOneByUid(Integer.valueOf(2))

    assert(u1.getAccountCreationTime != null)
    assert(u2.getAccountCreationTime != null)

    assert(u1.getAccountCreationTime.isEqual(exampleCreationTime))
    assert(u2.getAccountCreationTime.isEqual(exampleCreationTime))
  }

  it should "remain unchanged when updating unrelated fields" in {
    val userDao = new UserDao(getDSLContext.configuration())
    val u1 = userDao.fetchOneByUid(Integer.valueOf(1))
    val originalTime = u1.getAccountCreationTime

    u1.setComment("updated_comment")
    userDao.update(u1)

    val test_u1 = userDao.fetchOneByUid(Integer.valueOf(1))
    assert(test_u1.getAccountCreationTime.isEqual(originalTime))
  }

  it should "fallback to DB default when not explicitly set on insert" in {
    // account_creation_time TIMESTAMPTZ NOT NULL DEFAULT now()
    val userDao = new UserDao(getDSLContext.configuration())
    // Test user 3 on top of test user 1 and 2
    val userId = 3
    val tmp = new User
    tmp.setUid(Integer.valueOf(userId))
    tmp.setName("tmp_user")
    tmp.setRole(UserRoleEnum.REGULAR)
    tmp.setComment("tmp")
    // Account creation time not set
    userDao.insert(tmp)

    val fetched = userDao.fetchOneByUid(Integer.valueOf(3))
    assert(fetched.getAccountCreationTime != null)

    val now = OffsetDateTime.now(ZoneOffset.UTC)
    val diff = Duration.between(fetched.getAccountCreationTime, now).abs()
    assert(diff.toMinutes <= 2)
  }

  // Testing with user id 4
  it should "persist and retrieve a non-UTC offset time (ex: +09:00 JST)" in {
    val userId = 4
    insertAndAssertAccountCreation(
      uid = userId,
      ts = OffsetDateTime.parse("2020-06-15T12:34:56+09:00")
    )
  }

  // Testing with user id 5
  it should "persist and retrieve a leap day timestamp" in {
    val userId = 5
    insertAndAssertAccountCreation(
      uid = userId,
      ts = OffsetDateTime.parse("2024-02-29T23:59:59Z")
    )
  }

  // Testing with user id 6
  it should "persist and retrieve a future timestamp" in {
    val userId = 6
    insertAndAssertAccountCreation(
      uid = userId,
      ts = OffsetDateTime.parse("2100-12-31T23:59:59Z")
    )
  }

  "WorkflowResource /owner_name" should "return owner name as plain text" in {
    workflowResource.persistWorkflow(testWorkflow1, sessionUser1)

    val workflows = workflowResource.retrieveWorkflowsBySessionUser(sessionUser1)
    assert(workflows.nonEmpty)

    val wid =
      workflows
        .find(_.workflow.name == testWorkflow1.name)
        .map(_.workflow.wid)
        .getOrElse(workflows.head.workflow.wid)

    val ownerName = workflowResource.getOwnerName(wid)

    assert(ownerName == testUser.getName)
  }

  "/search API" should "be able to search for workflows in different columns in Workflow table" in {
    // testWorkflow1: {name: test_name, descrption: test_description, content: test_content}
    // search "test_name" or "test_description" or "test_content" should return testWorkflow1
    workflowResource.persistWorkflow(testWorkflow1, sessionUser1)
    workflowResource.persistWorkflow(testWorkflow3, sessionUser1)
    // search
    val DashboardWorkflowEntryList =
      dashboardResource
        .searchAllResourcesCall(
          sessionUser1,
          SearchQueryParams(keywords = getKeywordsArray(keywordInWorkflow1Content))
        )
        .results
    assert(DashboardWorkflowEntryList.head.workflow.get.ownerName.equals(testUser.getName))
    assert(DashboardWorkflowEntryList.length == 1)
    assertSameWorkflow(testWorkflow1, DashboardWorkflowEntryList.head.workflow.get)
  }

  it should "be able to search text phrases" in {
    // testWorkflow1: {name: "test_name", descrption: "test_description", content: "text phrase"}
    // search "text phrase" should return testWorkflow1
    workflowResource.persistWorkflow(testWorkflow1, sessionUser1)
    workflowResource.persistWorkflow(testWorkflow3, sessionUser1)
    val DashboardWorkflowEntryList =
      dashboardResource
        .searchAllResourcesCall(
          sessionUser1,
          SearchQueryParams(keywords = getKeywordsArray(keywordInWorkflow1Content))
        )
        .results
    assert(DashboardWorkflowEntryList.length == 1)
    assertSameWorkflow(testWorkflow1, DashboardWorkflowEntryList.head.workflow.get)
    val DashboardWorkflowEntryList1 =
      dashboardResource
        .searchAllResourcesCall(
          sessionUser1,
          SearchQueryParams(keywords = getKeywordsArray("text sear"))
        )
        .results
    assert(DashboardWorkflowEntryList1.isEmpty)
  }

  it should "return an all workflows when given an empty list of keywords" in {
    // search "" should return all workflows
    workflowResource.persistWorkflow(testWorkflow1, sessionUser1)
    workflowResource.persistWorkflow(testWorkflow3, sessionUser1)
    val DashboardWorkflowEntryList =
      dashboardResource.searchAllResourcesCall(sessionUser1, SearchQueryParams())
    assert(DashboardWorkflowEntryList.results.length == 2)
  }

  it should "return only single instance of workflow when owned and shared publicly" in {
    // Create a public workflow
    val publicWorkflow = WorkflowEntry(
      name = "public_workflow_1",
      description = testWorkflow1.description,
      content = testWorkflow1.content,
      isPublic = true
    )

    // Persist workflow with testUser as owner
    workflowResource.persistWorkflow(publicWorkflow, sessionUser1)

    val DashboardWorkflowEntryList =
      dashboardResource.searchAllResourcesCall(
        sessionUser1,
        SearchQueryParams(),
        includePublic = true
      )
    assert(DashboardWorkflowEntryList.results.length == 1)
    assertSameWorkflow(publicWorkflow, DashboardWorkflowEntryList.results.head.workflow.get)
  }

  it should "return only single instance of workflow when publicly and explicitly shared" in {
    // Create a public workflow
    val publicWorkflow = WorkflowEntry(
      name = "public_workflow_2",
      description = testWorkflow1.description,
      content = testWorkflow1.content,
      isPublic = true
    )

    // Persist workflow with testUser as owner
    val savedWorkflow = workflowResource.persistWorkflow(publicWorkflow, sessionUser1)

    // Share workflow with read access to testUser2
    val workflowAccessResource = new WorkflowAccessResource()
    workflowAccessResource.grantAccess(
      savedWorkflow.wid,
      testUser2.getEmail,
      "READ",
      sessionUser1
    )

    val DashboardWorkflowEntryList =
      dashboardResource.searchAllResourcesCall(
        sessionUser2,
        SearchQueryParams(),
        includePublic = true
      )
    assert(DashboardWorkflowEntryList.results.length == 1)
    assertSameWorkflow(publicWorkflow, DashboardWorkflowEntryList.results.head.workflow.get)
  }

  it should "be able to search with arbitrary number of keywords in different combinations" in {
    // testWorkflow1: {name: test_name, description: test_description, content: "key pair"}
    // search ["key"] or ["pair", "key"] should return the testWorkflow1
    workflowResource.persistWorkflow(testWorkflow1, sessionUser1)
    workflowResource.persistWorkflow(testWorkflow3, sessionUser1)
    // search with multiple keywords
    val keywords = new util.ArrayList[String]()
    keywords.add(keywordInWorkflow1Content)
    keywords.add(testWorkflow1.description)
    val DashboardWorkflowEntryList = dashboardResource
      .searchAllResourcesCall(sessionUser1, SearchQueryParams(keywords = keywords))
      .results
    assert(DashboardWorkflowEntryList.size == 1)
    assert(DashboardWorkflowEntryList.head.workflow.get.ownerName.equals(testUser.getName))
    assertSameWorkflow(testWorkflow1, DashboardWorkflowEntryList.head.workflow.get)

    keywords.add("nonexistent")
    val DashboardWorkflowEntryList2 = dashboardResource
      .searchAllResourcesCall(sessionUser1, SearchQueryParams(keywords = keywords))
      .results
    assert(DashboardWorkflowEntryList2.isEmpty)

    val keywordsReverseOrder = new util.ArrayList[String]()
    keywordsReverseOrder.add(testWorkflow1.description)
    keywordsReverseOrder.add(keywordInWorkflow1Content)
    val DashboardWorkflowEntryList1 =
      dashboardResource
        .searchAllResourcesCall(sessionUser1, SearchQueryParams(keywords = keywordsReverseOrder))
        .results
    assert(DashboardWorkflowEntryList1.size == 1)
    assert(DashboardWorkflowEntryList1.head.workflow.get.ownerName.equals(testUser.getName))
    assertSameWorkflow(testWorkflow1, DashboardWorkflowEntryList1.head.workflow.get)

  }

  it should "handle reserved characters in the keywords" in {
    // testWorkflow1: {name: test_name, description: test_description, content: "key pair"}
    // search "key+-pair" or "key@pair" or "key+" or "+key" should return testWorkflow1
    workflowResource.persistWorkflow(testWorkflow1, sessionUser1)
    workflowResource.persistWorkflow(testWorkflow3, sessionUser1)

    def testInner(keywords: String): Unit = {
      val DashboardWorkflowEntryList = dashboardResource
        .searchAllResourcesCall(
          sessionUser1,
          SearchQueryParams(keywords = getKeywordsArray(keywords))
        )
        .results
      assert(DashboardWorkflowEntryList.size == 1)
      assert(DashboardWorkflowEntryList.head.workflow.get.ownerName.equals(testUser.getName))
      assertSameWorkflow(testWorkflow1, DashboardWorkflowEntryList.head.workflow.get)
    }

    testInner(keywordInWorkflow1Content + "+-@()<>~*\"" + keywordInWorkflow1Content)
    testInner(keywordInWorkflow1Content + "@" + keywordInWorkflow1Content)
    testInner(keywordInWorkflow1Content + "+-@()<>~*\"")
    testInner("+-@()<>~*\"" + keywordInWorkflow1Content)

  }

  it should "return all workflows when keywords only contains reserved keywords +-@()<>~*\"" in {
    // search "+-@()<>~*"" should return all workflows
    workflowResource.persistWorkflow(testWorkflow1, sessionUser1)
    workflowResource.persistWorkflow(testWorkflow3, sessionUser1)

    val DashboardWorkflowEntryList =
      dashboardResource
        .searchAllResourcesCall(sessionUser1, SearchQueryParams(getKeywordsArray("+-@()<>~*\"")))
        .results
    assert(DashboardWorkflowEntryList.size == 2)

  }

  it should "not be able to search workflows from different user accounts" in {
    // user1 has workflow1
    // user2 has workflow2
    // users should only be able to search for workflows they have access to
    workflowResource.persistWorkflow(testWorkflow1, sessionUser1)
    workflowResource.persistWorkflow(testWorkflow2, sessionUser2)
    workflowResource.persistWorkflow(testWorkflow3, sessionUser1)

    def test(user: SessionUser, workflow: WorkflowEntry): Unit = {
      // search with reserved characters in keywords
      val DashboardWorkflowEntryList =
        dashboardResource
          .searchAllResourcesCall(
            user,
            SearchQueryParams(getKeywordsArray(workflow.description))
          )
          .results
      assert(DashboardWorkflowEntryList.size == 1)
      assert(DashboardWorkflowEntryList.head.workflow.get.ownerName.equals(user.getName()))
      assertSameWorkflow(workflow, DashboardWorkflowEntryList.head.workflow.get)
    }

    test(sessionUser1, testWorkflow1)
    test(sessionUser2, testWorkflow2)
  }

  it should "return a proper condition for a single owner" in {
    val ownerList = new java.util.ArrayList[String](util.Arrays.asList("owner1"))
    val ownerFilter: Condition =
      FulltextSearchQueryUtils.getContainsFilter(ownerList, USER.EMAIL)
    assert(ownerFilter.toString == USER.EMAIL.eq("owner1").toString)
  }

  it should "return a proper condition for multiple owners" in {
    val ownerList = new java.util.ArrayList[String](util.Arrays.asList("owner1", "owner2"))
    val ownerFilter: Condition =
      FulltextSearchQueryUtils.getContainsFilter(ownerList, USER.EMAIL)
    assert(ownerFilter.toString == USER.EMAIL.eq("owner1").or(USER.EMAIL.eq("owner2")).toString)
  }

  it should "return a proper condition for a single workflowID" in {
    val workflowIdList = new java.util.ArrayList[Integer](util.Arrays.asList(Integer.valueOf(1)))
    val workflowIdFilter: Condition =
      FulltextSearchQueryUtils.getContainsFilter(workflowIdList, WORKFLOW.WID)
    assert(workflowIdFilter.toString == WORKFLOW.WID.eq(Integer.valueOf(1)).toString)
  }

  it should "return a proper condition for multiple workflowIDs" in {
    val workflowIdList = new java.util.ArrayList[Integer](
      util.Arrays.asList(Integer.valueOf(1), Integer.valueOf(2))
    )
    val workflowIdFilter: Condition =
      FulltextSearchQueryUtils.getContainsFilter(workflowIdList, WORKFLOW.WID)
    assert(
      workflowIdFilter.toString == WORKFLOW.WID
        .eq(Integer.valueOf(1))
        .or(WORKFLOW.WID.eq(Integer.valueOf(2)))
        .toString
    )
  }

  it should "return a proper condition for creation date type with specific start and end date" in {
    val dateFilter: Condition =
      FulltextSearchQueryUtils.getDateFilter(
        "2023-01-01",
        "2023-12-31",
        RESOURCE.CREATION_TIME
      )
    val dateFormat = new SimpleDateFormat("yyyy-MM-dd")
    val startTimestamp = new Timestamp(dateFormat.parse("2023-01-01").getTime)
    val endTimestamp =
      new Timestamp(
        dateFormat.parse("2023-12-31").getTime + TimeUnit.DAYS.toMillis(1) - 1
      )
    assert(
      dateFilter.toString == RESOURCE.CREATION_TIME.between(startTimestamp, endTimestamp).toString
    )
  }

  it should "return a proper condition for modification date type with specific start and end date" in {
    val dateFilter: Condition =
      FulltextSearchQueryUtils.getDateFilter(
        "2023-01-01",
        "2023-12-31",
        WORKFLOW.LAST_MODIFIED_TIME
      )
    val dateFormat = new SimpleDateFormat("yyyy-MM-dd")
    val startTimestamp = new Timestamp(dateFormat.parse("2023-01-01").getTime)
    val endTimestamp =
      new Timestamp(
        dateFormat.parse("2023-12-31").getTime + TimeUnit.DAYS.toMillis(1) - 1
      )
    assert(
      dateFilter.toString == WORKFLOW.LAST_MODIFIED_TIME
        .between(startTimestamp, endTimestamp)
        .toString
    )
  }

  it should "throw a ParseException when endDate is invalid" in {
    assertThrows[ParseException] {
      FulltextSearchQueryUtils.getDateFilter(
        "2023-01-01",
        "invalidDate",
        RESOURCE.CREATION_TIME
      )
    }
  }

  "getOperatorsFilter" should "return a noCondition when the input operators list is empty" in {
    val operatorsFilter: Condition =
      FulltextSearchQueryUtils.getOperatorsFilter(
        Collections.emptyList[String](),
        WORKFLOW.CONTENT
      )
    assert(operatorsFilter.toString == noCondition().toString)
  }

  it should "return a proper condition for a single operator" in {
    val operatorsList = new java.util.ArrayList[String](util.Arrays.asList("operator1"))
    val operatorsFilter: Condition =
      FulltextSearchQueryUtils.getOperatorsFilter(operatorsList, WORKFLOW.CONTENT)
    val searchKey = "%\"operatorType\":\"operator1\"%"
    assert(operatorsFilter.toString == WORKFLOW.CONTENT.likeIgnoreCase(searchKey).toString)
  }

  it should "return a proper condition for multiple operators" in {
    val operatorsList =
      new java.util.ArrayList[String](util.Arrays.asList("operator1", "operator2"))
    val operatorsFilter: Condition =
      FulltextSearchQueryUtils.getOperatorsFilter(operatorsList, WORKFLOW.CONTENT)
    val searchKey1 = "%\"operatorType\":\"operator1\"%"
    val searchKey2 = "%\"operatorType\":\"operator2\"%"
    assert(
      operatorsFilter.toString == WORKFLOW.CONTENT
        .likeIgnoreCase(searchKey1)
        .or(WORKFLOW.CONTENT.likeIgnoreCase(searchKey2))
        .toString
    )
  }

  "/search API" should "be able to search for resources by keyword" in {

    workflowResource.persistWorkflow(testWorkflow1, sessionUser1)
    // search
    val DashboardClickableFileEntryList =
      dashboardResource.searchAllResourcesCall(
        sessionUser1,
        SearchQueryParams(getKeywordsArray("test"))
      )
    assert(DashboardClickableFileEntryList.results.length == 1)

  }

  it should "return all resources when no keyword provided" in {
    workflowResource.persistWorkflow(testWorkflow1, sessionUser1)
    val DashboardClickableFileEntryList =
      dashboardResource.searchAllResourcesCall(
        sessionUser1,
        SearchQueryParams(getKeywordsArray(""))
      )
    assert(DashboardClickableFileEntryList.results.length == 1)
  }

  it should "return multiple matching resources from a single resource type" in {
    workflowResource.persistWorkflow(testWorkflow1, sessionUser1)
    workflowResource.persistWorkflow(testWorkflow2, sessionUser1)
    val DashboardClickableFileEntryList =
      dashboardResource.searchAllResourcesCall(
        sessionUser1,
        SearchQueryParams(getKeywordsArray("test"))
      )
    assert(DashboardClickableFileEntryList.results.length == 2)
  }

  it should "handle multiple keywords correctly" in {
    workflowResource.persistWorkflow(testWorkflow1, sessionUser1)
    workflowResource.persistWorkflow(testWorkflow2, sessionUser1)
    val DashboardClickableFileEntryList =
      dashboardResource.searchAllResourcesCall(
        sessionUser1,
        SearchQueryParams(getKeywordsArray("test", "workflow1"))
      )
    assert(
      DashboardClickableFileEntryList.results.length == 1
    ) // should only return test_workflow1
  }

  it should "filter results by different resourceType" in {
    // create 3 workflows
    workflowResource.persistWorkflow(testWorkflow1, sessionUser1)
    workflowResource.persistWorkflow(testWorkflow2, sessionUser1)
    workflowResource.persistWorkflow(testWorkflow3, sessionUser1)
    // search resources with all resourceType
    var DashboardClickableFileEntryList =
      dashboardResource.searchAllResourcesCall(
        sessionUser1,
        SearchQueryParams(getKeywordsArray("test"))
      )
    assert(DashboardClickableFileEntryList.results.length == 3)

    // filter resources by workflow
    DashboardClickableFileEntryList = dashboardResource.searchAllResourcesCall(
      sessionUser1,
      SearchQueryParams(resourceType = "workflow", keywords = getKeywordsArray("test"))
    )
    assert(DashboardClickableFileEntryList.results.length == 3)

    // filter resources by dataset
    DashboardClickableFileEntryList = dashboardResource.searchAllResourcesCall(
      sessionUser1,
      SearchQueryParams(resourceType = "dataset", keywords = getKeywordsArray("test"))
    )
    assert(DashboardClickableFileEntryList.results.isEmpty)

    // The counts above cannot distinguish a working filter from an ignored one, because every
    // seeded row is a workflow (DatasetSearchQueryBuilderSpec and ModelSearchQueryBuilderSpec
    // search the other kinds). Asserting that an unrecognised value is rejected pins that
    // resourceType is dispatched on, not ignored.
    assertThrows[BadRequestException] {
      dashboardResource.searchAllResourcesCall(
        sessionUser1,
        SearchQueryParams(resourceType = "project", keywords = getKeywordsArray("test"))
      )
    }
  }

  it should "return resources that match any of all provided keywords" in {
    // This test is designed to verify that the searchAllResources function correctly
    // returns resources that match all of the provided keywords

    workflowResource.persistWorkflow(testWorkflow1, sessionUser1)
    workflowResource.persistWorkflow(testWorkflow2, sessionUser1)
    // Perform search with multiple keywords
    val DashboardClickableFileEntryList =
      dashboardResource.searchAllResourcesCall(
        sessionUser1,
        SearchQueryParams(keywords = getKeywordsArray("test", "workflow2"))
      )

    // Assert that the search results include resources that match any of the provided keywords
    assert(DashboardClickableFileEntryList.results.length == 1)
  }

  it should "not return resources that belong to a different user" in {
    // This test is designed to verify that the searchAllResources function does not return resources that belong to a different user

    // Create a workflow for a different user (sessionUser2)
    workflowResource.persistWorkflow(testWorkflow1, sessionUser2)

    // Perform search for resources using sessionUser1
    val DashboardClickableFileEntryList =
      dashboardResource.searchAllResourcesCall(
        sessionUser1,
        SearchQueryParams(keywords = getKeywordsArray("test"))
      )

    // Assert that the search results do not include the workflow that belongs to the different user
    // Assuming that DashboardClickableFileEntryList is a list of resources where each resource has a `user` property
    assert(DashboardClickableFileEntryList.results.isEmpty)
  }

  it should "paginate results correctly" in {
    // This test is designed to verify that the pagination works correctly

    // Create 11 workflows
    for (i <- 1 to 11) {
      workflowResource.persistWorkflow(
        WorkflowEntry(
          name = s"test_pagination_workflow$i",
          description = "",
          content = exampleContent
        ),
        sessionUser1
      )
    }

    // Request the first page of results (page size is 10)
    val firstPage =
      dashboardResource.searchAllResourcesCall(sessionUser1, SearchQueryParams(count = 10))

    // Assert that the first page has 10 results
    assert(firstPage.results.length == 10)
    assert(firstPage.more) // Assert that there are more results to be fetched

    // Request the second page of results
    val secondPage =
      dashboardResource.searchAllResourcesCall(
        sessionUser1,
        SearchQueryParams(count = 10, offset = 10)
      )

    // Assert that the second page has 1 results
    assert(secondPage.results.length == 1)

    // Assert that the results are unique across all pages
    val allResults = firstPage.results ++ secondPage.results
    assert(allResults.distinct.length == allResults.length)
  }

  it should "order workflow by name correctly" in {
    // Create several resources with different names
    workflowResource.persistWorkflow(testWorkflow1, sessionUser1)
    workflowResource.persistWorkflow(testWorkflow3, sessionUser1)
    workflowResource.persistWorkflow(testWorkflow2, sessionUser1)

    // Retrieve resources ordered by name in ascending order
    var resources =
      dashboardResource.searchAllResourcesCall(
        sessionUser1,
        SearchQueryParams(resourceType = "workflow", orderBy = "NameAsc")
      )

    // Check the order of the results
    assert(resources.results(0).workflow.get.workflow.name == "test_workflow1")
    assert(resources.results(1).workflow.get.workflow.name == "test_workflow2")
    assert(resources.results(2).workflow.get.workflow.name == "test_workflow3")

    resources = dashboardResource.searchAllResourcesCall(
      sessionUser1,
      SearchQueryParams(resourceType = "workflow", orderBy = "NameDesc")
    )
    // Check the order of the results
    assert(resources.results(0).workflow.get.workflow.name == "test_workflow3")
    assert(resources.results(1).workflow.get.workflow.name == "test_workflow2")
    assert(resources.results(2).workflow.get.workflow.name == "test_workflow1")
  }

  it should "order workflow by execution time correctly" in {
    // Create several resources with different names (no execution times are set, but the SQL query should parse correctly)
    workflowResource.persistWorkflow(testWorkflow1, sessionUser1)
    workflowResource.persistWorkflow(testWorkflow3, sessionUser1)
    workflowResource.persistWorkflow(testWorkflow2, sessionUser1)

    // Retrieve resources ordered by execution time ascending
    var resources =
      dashboardResource.searchAllResourcesCall(
        sessionUser1,
        SearchQueryParams(resourceType = "workflow", orderBy = "ExecutionTimeAsc")
      )

    // Execution times are null so order is not guaranteed, but we verify it returns 3 results
    assert(resources.results.length == 3)

    // Retrieve resources ordered by execution time descending
    resources = dashboardResource.searchAllResourcesCall(
      sessionUser1,
      SearchQueryParams(resourceType = "workflow", orderBy = "ExecutionTimeDesc")
    )

    // Verify it returns 3 results
    assert(resources.results.length == 3)
  }

  it should "include workflow cover image in search results" in {
    // Create workflow
    workflowResource.persistWorkflow(testWorkflow1, sessionUser1)

    // Set cover image
    val workflowId =
      workflowResource.retrieveWorkflowsBySessionUser(sessionUser1).head.workflow.wid

    val coverImage = "data:image/jpeg;base64,/9j/4AAQSkZJRg=="
    workflowResource.setCoverImage(
      workflowId,
      CoverImageRequest(coverImage),
      sessionUser1
    )

    // Search workflows
    val results =
      dashboardResource.searchAllResourcesCall(
        sessionUser1,
        SearchQueryParams(resourceType = "workflow")
      )

    // Verify cover image is included in response
    assert(results.results.length == 1)

    val workflowEntry = results.results.head.workflow.get
    assert(workflowEntry.coverImage.contains(coverImage))
  }

  it should "create a workflow with coverImage set to None" in {
    val workflow = WorkflowEntry(name = "test_create_workflow", content = exampleContent)

    val result = workflowResource.createWorkflow(workflow, sessionUser1)

    assert(result.workflow.name == "test_create_workflow")
    assert(result.coverImage.isEmpty)
  }

  // ─── read/query and mutation endpoints (issue #7224) ────────────────────────

  // Each test seeds its own workflow; afterEach deletes them.
  private def seedWorkflow(
      user: SessionUser,
      name: String,
      description: String = "desc",
      content: String = "{}"
  ): DashboardWorkflow =
    workflowResource.createWorkflow(
      WorkflowEntry(name = name, description = description, content = content),
      user
    )

  "WorkflowResource.retrieveWorkflow" should "return the workflow for a user with access" in {
    val wid = seedWorkflow(sessionUser1, "retrieve-me", "the-desc", "{\"a\":1}").workflow.wid
    val result: WorkflowWithPrivilege = workflowResource.retrieveWorkflow(wid, sessionUser1)
    assert(result.wid == wid)
    assert(result.name == "retrieve-me")
    assert(result.description == "the-desc")
    assert(!result.readonly) // the owner has write access
  }

  it should "throw ForbiddenException for a user without access" in {
    val wid = seedWorkflow(sessionUser1, "no-access-wf").workflow.wid
    assertThrows[ForbiddenException](workflowResource.retrieveWorkflow(wid, sessionUser2))
  }

  "WorkflowResource.retrieveIDs" should "return the ids of the user's accessible workflows" in {
    val wid = seedWorkflow(sessionUser1, "id-wf").workflow.wid
    assert(workflowResource.retrieveIDs(sessionUser1).asScala.contains(wid.toString))
  }

  "WorkflowResource.retrieveOwners" should "return the owner email of every accessible workflow" in {
    assert(workflowResource.retrieveOwners(sessionUser2).isEmpty) // user2 has no access yet
    val wid = seedWorkflow(sessionUser1, "owned-wf").workflow.wid

    // the owner sees itself as the owner
    assert(workflowResource.retrieveOwners(sessionUser1).asScala.toList == List(testUser.getEmail))

    // grant user2 read access -> user2 now sees user1 (the owner), not itself
    ResourceFixtures.share(getDSLContext, wid, testUser2.getUid, PrivilegeEnum.READ)
    assert(workflowResource.retrieveOwners(sessionUser2).asScala.toList == List(testUser.getEmail))
  }

  "WorkflowResource" should "give an owner full access with no row of theirs in the access list" in {
    val wid = seedWorkflow(sessionUser1, "owner-without-row").workflow.wid
    // Owning a workflow is the access: its access list holds only who it is shared with.
    assert(getDSLContext.fetchCount(RESOURCE_ACCESS, RESOURCE_ACCESS.RID.eq(wid)) == 0)
    assert(
      getDSLContext
        .select(RESOURCE.OWNER_UID)
        .from(RESOURCE)
        .where(RESOURCE.RID.eq(wid))
        .fetchOne(RESOURCE.OWNER_UID) == testUser.getUid
    )

    val listed = workflowResource.retrieveWorkflowsBySessionUser(sessionUser1)
    assert(listed.map(_.workflow.wid) == List(wid))
    assert(listed.head.accessLevel == "WRITE")

    val searched =
      dashboardResource.searchAllResourcesCall(sessionUser1, SearchQueryParams()).results
    assert(
      searched.flatMap(_.workflow).map(w => (w.workflow.wid, w.accessLevel)) == List(
        wid -> "WRITE"
      )
    )

    assert(workflowResource.retrieveIDs(sessionUser1).asScala.toList == List(wid.toString))
    assert(workflowResource.retrieveOwners(sessionUser1).asScala.toList == List(testUser.getEmail))
    assert(!workflowResource.retrieveWorkflow(wid, sessionUser1).readonly)
  }

  "WorkflowResource name/type/description/owner/size lookups" should "reflect the seeded workflow" in {
    val content = "{\"nodes\":42}"
    val wid = seedWorkflow(sessionUser1, "lookup-wf", "look-desc", content).workflow.wid

    assert(workflowResource.getWorkflowName(wid) == "lookup-wf")
    assert(workflowResource.getWorkflowType(wid) == "Private") // not public by default
    assert(workflowResource.getWorkflowDescription(wid) == "look-desc")
    assert(workflowResource.getOwnerName(wid) == testUser.getName)

    val sizes = workflowResource.getSize(java.util.List.of(wid))
    assert(sizes.get(wid) == content.length)
  }

  "WorkflowResource.getSize" should "return an empty map for a null or empty id list" in {
    assert(workflowResource.getSize(null).isEmpty)
    assert(workflowResource.getSize(Collections.emptyList()).isEmpty)
  }

  "WorkflowResource.updateWorkflowName" should "rename the workflow" in {
    val wid = seedWorkflow(sessionUser1, "before-name").workflow.wid
    val update = WorkflowEntry(wid = wid, name = "after-name")

    workflowResource.updateWorkflowName(update, sessionUser1)
    assert(workflowResource.getWorkflowName(wid) == "after-name")
  }

  "WorkflowResource.updateWorkflowDescription" should "update the description" in {
    val wid = seedWorkflow(sessionUser1, "desc-wf", "old-desc").workflow.wid
    val update = WorkflowEntry(wid = wid, description = "new-desc")

    workflowResource.updateWorkflowDescription(update, sessionUser1)
    assert(workflowResource.getWorkflowDescription(wid) == "new-desc")
  }

  "WorkflowResource.makePublic / makePrivate" should "flip the public flag and publish/unpublish the workflow" in {
    val wid = seedWorkflow(sessionUser1, "pub-wf").workflow.wid
    assert(workflowResource.getWorkflowType(wid) == "Private")

    workflowResource.makePublic(wid, sessionUser1)
    assert(workflowResource.getWorkflowType(wid) == "Public")
    assert(workflowResource.retrievePublicWorkflow(wid).wid == wid)

    workflowResource.makePrivate(wid, sessionUser1)
    assert(workflowResource.getWorkflowType(wid) == "Private")
  }

  it should "reject a user without write access with ForbiddenException" in {
    val wid = seedWorkflow(sessionUser1, "pub-forbidden").workflow.wid
    assertThrows[ForbiddenException](workflowResource.makePublic(wid, sessionUser2))
  }

  "WorkflowResource.retrievePublicWorkflow" should "throw NotFoundException for a private workflow" in {
    val wid = seedWorkflow(sessionUser1, "public-private-wf").workflow.wid
    assertThrows[NotFoundException](workflowResource.retrievePublicWorkflow(wid))
  }

  it should "throw NotFoundException for a wid that does not exist" in {
    val wid = seedWorkflow(sessionUser1, "public-missing-wf").workflow.wid
    assertThrows[NotFoundException](workflowResource.retrievePublicWorkflow(wid + 100000))
  }

  "WorkflowResource.duplicateWorkflow" should "create a distinct copy owned by the user" in {
    val wid = seedWorkflow(sessionUser1, "dup-src", "d", contentWithOperator).workflow.wid

    val copies = workflowResource.duplicateWorkflow(WorkflowIDs(List(wid)), sessionUser1)

    assert(copies.size == 1)
    assert(copies.head.workflow.name == "dup-src_copy")
    assert(copies.head.workflow.wid != wid) // a new workflow, not the original
    // with a new id for each node, and its result named after its operation's
    val copied = objectMapper.readTree(copies.head.workflow.content)
    val operation = copied.get("operations").get(0).get("id").asText()
    assert(operation.startsWith("CSVFileScan-operator-"))
    assert(copied.get("results").get(0).get("id").asText() == s"$operation:output-0")
    val names =
      workflowResource.retrieveWorkflowsBySessionUser(sessionUser1).map(_.workflow.name)
    assert(names.contains("dup-src") && names.contains("dup-src_copy"))
  }

  // ─── shared-access and failure paths (issue #7591) ──────────────────────────

  /**
    * A workflow's content as the app saves it, with one operation `id` of `operatorType` and its
    * result, and `besides` after the contract's fields.
    */
  private def contentWith(id: String, operatorType: String, besides: String = ""): String =
    s"""{"versions":[],"externalResources":[],"results":[{"id":"$id:output-0",""" +
      s""""operation":"$id","port":"output-0","kept":false,"position":{"x":200,"y":0}}],""" +
      s""""resultVersions":[],"operations":[{"id":"$id","operatorType":"$operatorType",""" +
      s""""operatorVersion":"1",""" +
      s""""settings":{},"inputPorts":[],"outputPorts":[{"portID":"output-0"}],""" +
      s""""position":{"x":0,"y":0}}],"reads":[],"notes":[],""" +
      s""""settings":{"dataTransferBatchSize":400}$besides}"""

  // Duplicate and clone give each node of the content a new id.
  private val contentWithOperator = contentWith("op1", "CSVFileScan")

  /** A workflow's content with nothing on it, as the app saves it. */
  private val emptyContent =
    """{"versions":[],"externalResources":[],"results":[],"resultVersions":[],"operations":[],""" +
      """"reads":[],"notes":[],"settings":{"dataTransferBatchSize":400}}"""

  private def grantAccess(wid: Integer, user: User, privilege: PrivilegeEnum): Unit =
    ResourceFixtures.share(getDSLContext, wid, user.getUid, privilege)

  // A request whose remote address is a valid IPv4 so recordCloneAction stores it.
  private def cloneRequest: HttpServletRequest = {
    val r = stub[HttpServletRequest]
    (r.getRemoteAddr _).when().returns("127.0.0.1")
    r
  }

  private def workflowNamesOf(user: SessionUser): List[String] =
    workflowResource.retrieveWorkflowsBySessionUser(user).map(_.workflow.name)

  private def versionCount(wid: Integer): Int =
    getDSLContext.fetchCount(WORKFLOW_VERSION, WORKFLOW_VERSION.WID.eq(wid))

  "WorkflowResource.getWorkflowName (companion)" should "return the stored name" in {
    val wid = seedWorkflow(sessionUser1, "companion-name-wf").workflow.wid
    assert(WorkflowResource.getWorkflowName(wid) == "companion-name-wf")
  }

  it should "throw NotFoundException for a wid that does not exist" in {
    val wid = seedWorkflow(sessionUser1, "companion-missing-wf").workflow.wid
    assertThrows[NotFoundException](WorkflowResource.getWorkflowName(wid + 100000))
  }

  "WorkflowResource.persistWorkflow" should "update the workflow in place for its owner and record a version" in {
    val workflow = seedWorkflow(sessionUser1, "persist-owner", "d", "{\"a\":1}").workflow
    val versionsBefore = versionCount(workflow.wid)

    val persisted =
      workflowResource.persistWorkflow(workflow.copy(content = "{\"a\":2}"), sessionUser1)

    assert(persisted.content == "{\"a\":2}")
    assert(workflowResource.retrieveWorkflow(workflow.wid, sessionUser1).content == "{\"a\":2}")
    assert(versionCount(workflow.wid) == versionsBefore + 1)
    // updating must not create a second workflow
    assert(workflowNamesOf(sessionUser1) == List("persist-owner"))
  }

  it should "let a non-owner with write access update the workflow and record a version" in {
    val workflow = seedWorkflow(sessionUser1, "persist-writer", "d", "{\"a\":1}").workflow
    grantAccess(workflow.wid, testUser2, PrivilegeEnum.WRITE)
    val versionsBefore = versionCount(workflow.wid)

    workflowResource.persistWorkflow(workflow.copy(content = "{\"a\":3}"), sessionUser2)

    assert(workflowResource.retrieveWorkflow(workflow.wid, sessionUser1).content == "{\"a\":3}")
    assert(versionCount(workflow.wid) == versionsBefore + 1)
    // Guards rather than pins: both already hold before persistWorkflow is called, since
    // seedWorkflow and grantAccess establish them and a save writes only the workflow's name,
    // description and content, and a version. They document the intent -- the writer updates the
    // owner's workflow rather than getting a copy of its own -- while the two assertions above
    // carry the actual pin.
    assert(workflowResource.getOwnerName(workflow.wid) == testUser.getName)
    assert(workflowNamesOf(sessionUser2) == List("persist-writer"))
  }

  it should "reject a non-owner with only read access" in {
    val workflow = seedWorkflow(sessionUser1, "persist-reader", "d", "{\"a\":1}").workflow
    grantAccess(workflow.wid, testUser2, PrivilegeEnum.READ)

    assertThrows[ForbiddenException](
      workflowResource.persistWorkflow(workflow.copy(content = "{\"a\":9}"), sessionUser2)
    )
    assert(workflowResource.retrieveWorkflow(workflow.wid, sessionUser1).content == "{\"a\":1}")
  }

  it should "reject a user with no access to an existing workflow" in {
    val workflow = seedWorkflow(sessionUser1, "persist-no-access", "d", "{\"a\":1}").workflow

    assertThrows[ForbiddenException](
      workflowResource.persistWorkflow(workflow.copy(content = "{\"a\":9}"), sessionUser2)
    )
    assert(workflowResource.retrieveWorkflow(workflow.wid, sessionUser1).content == "{\"a\":1}")
    // the rejected persist must not silently create a copy owned by the caller
    assert(workflowNamesOf(sessionUser2).isEmpty)
  }

  "WorkflowResource.createWorkflow" should "reject a workflow that already carries an id" in {
    val existing = seedWorkflow(sessionUser1, "already-has-id").workflow

    assertThrows[BadRequestException](workflowResource.createWorkflow(existing, sessionUser1))
    assert(workflowNamesOf(sessionUser1) == List("already-has-id"))
  }

  "WorkflowResource.updateWorkflowName" should "accept a non-owner with write access" in {
    val wid = seedWorkflow(sessionUser1, "writer-rename").workflow.wid
    grantAccess(wid, testUser2, PrivilegeEnum.WRITE)
    val update = WorkflowEntry(wid = wid, name = "renamed-by-writer")

    workflowResource.updateWorkflowName(update, sessionUser2)

    assert(workflowResource.getWorkflowName(wid) == "renamed-by-writer")
  }

  it should "reject a user with neither ownership nor write access" in {
    val wid = seedWorkflow(sessionUser1, "no-access-rename").workflow.wid
    val update = WorkflowEntry(wid = wid, name = "should-not-apply")

    assertThrows[ForbiddenException](workflowResource.updateWorkflowName(update, sessionUser2))
    assert(workflowResource.getWorkflowName(wid) == "no-access-rename")
  }

  "WorkflowResource.makePrivate" should "reject a user without write access" in {
    val wid = seedWorkflow(sessionUser1, "private-forbidden").workflow.wid
    workflowResource.makePublic(wid, sessionUser1)

    assertThrows[ForbiddenException](workflowResource.makePrivate(wid, sessionUser2))
    assert(workflowResource.getWorkflowType(wid) == "Public")
  }

  "WorkflowResource.cloneWorkflow" should "copy the workflow to the caller and record the clone" in {
    // The source is made public because that is the flow this endpoint serves: the hub's clone
    // button, on someone else's published workflow.
    val wid = seedWorkflow(sessionUser1, "clone-src", "d", contentWithOperator).workflow.wid
    workflowResource.makePublic(wid, sessionUser1)

    val newWid = workflowResource.cloneWorkflow(wid, sessionUser2, cloneRequest)

    assert(newWid != wid)
    val clone = workflowResource.retrieveWorkflow(newWid, sessionUser2)
    assert(clone.name == "clone-src_clone")
    assert(clone.description == "d")
    assert(!clone.content.contains("\"op1\"")) // operator ids are reassigned
    assert(clone.content.contains("\"CSVFileScan\""))
    assert(!clone.isPublished) // the clone starts private; the source's publicness is not inherited
    // the clone belongs to the caller, not to the original owner
    assert(workflowResource.getOwnerName(newWid) == testUser2.getName)
    assert(
      getDSLContext.fetchCount(
        WORKFLOW_USER_CLONES,
        WORKFLOW_USER_CLONES.WID.eq(wid).and(WORKFLOW_USER_CLONES.UID.eq(testUser2.getUid))
      ) == 1
    )
  }

  it should "clone a private workflow the caller has been granted read access to" in {
    val wid = seedWorkflow(sessionUser1, "clone-shared", "d", contentWithOperator).workflow.wid
    grantAccess(wid, testUser2, PrivilegeEnum.READ)

    val newWid = workflowResource.cloneWorkflow(wid, sessionUser2, cloneRequest)

    assert(workflowResource.retrieveWorkflow(newWid, sessionUser2).name == "clone-shared_clone")
  }

  it should "reject a caller with no access to the source workflow" in {
    val wid =
      seedWorkflow(sessionUser1, "clone-forbidden", "d", contentWithOperator).workflow.wid

    assertThrows[ForbiddenException](
      workflowResource.cloneWorkflow(wid, sessionUser2, cloneRequest)
    )

    // no copy reached the caller, and the rejected attempt was not recorded as a clone
    assert(workflowNamesOf(sessionUser2).isEmpty)
    assert(getDSLContext.fetchCount(WORKFLOW_USER_CLONES, WORKFLOW_USER_CLONES.WID.eq(wid)) == 0)
  }

  "WorkflowResource.duplicateWorkflow" should "wrap a failure raised while copying the workflow in a WebApplicationException" in {
    // "[]" is no workflow's content, so giving its nodes new ids throws.
    //
    // Note what this does NOT pin: what becomes of the copies made before a failure.
    // The copy of the content fails before createWorkflow inserts anything, so "no copy was
    // created" holds here whatever the endpoint does with a copy it had already made. Pinning
    // that would need a failure raised after an insert, and there is no seam for one.
    val wid = seedWorkflow(sessionUser1, "dup-no-workflow", content = "[]").workflow.wid

    val thrown = intercept[WebApplicationException](
      workflowResource.duplicateWorkflow(WorkflowIDs(List(wid)), sessionUser1)
    )

    // not a ForbiddenException/BadRequestException, which the same catch swallows
    assert(thrown.getClass == classOf[WebApplicationException])
    assert(thrown.getCause.isInstanceOf[IllegalArgumentException])
    assert(workflowNamesOf(sessionUser1) == List("dup-no-workflow"))
  }

  "WorkflowResource.deleteWorkflow" should "wrap an unexpected failure in a WebApplicationException" in {
    // A request body without a "wids" field deserializes to a null list.
    val thrown = intercept[WebApplicationException](
      workflowResource.deleteWorkflow(WorkflowIDs(null), sessionUser1)
    )

    assert(thrown.getClass == classOf[WebApplicationException])
    assert(thrown.getCause.isInstanceOf[NullPointerException])
  }

  it should "delete nothing and refuse when one of the workflows is not the user's own (issue #9434)" in {
    val ownBefore = seedWorkflow(sessionUser1, "own-before").workflow.wid
    val shared = seedWorkflow(sessionUser2, "shared-with-user1").workflow.wid
    val ownAfter = seedWorkflow(sessionUser1, "own-after").workflow.wid
    grantAccess(shared, testUser, PrivilegeEnum.WRITE)

    assertThrows[ForbiddenException](
      workflowResource.deleteWorkflow(WorkflowIDs(List(ownBefore, shared, ownAfter)), sessionUser1)
    )

    assert(
      workflowNamesOf(sessionUser1).sorted == List("own-after", "own-before", "shared-with-user1")
    )
  }

  it should "delete all of the user's own workflows in one request" in {
    val first = seedWorkflow(sessionUser1, "own-1").workflow.wid
    val second = seedWorkflow(sessionUser1, "own-2").workflow.wid

    workflowResource.deleteWorkflow(WorkflowIDs(List(first, second)), sessionUser1)

    assert(workflowNamesOf(sessionUser1).isEmpty)
  }

  // An execution's tables are found by their names, and a replay log that cannot be deleted
  // is left: a row that names a location nothing can decode does not stop a delete.
  it should "still delete the workflow when a stored execution URI cannot be decoded" in {
    val wid = seedWorkflow(sessionUser1, "undecodable-uri-wf").workflow.wid
    getDSLContext
      .insertInto(WORKFLOW_EXECUTIONS)
      .set(WORKFLOW_EXECUTIONS.VID, WorkflowVersionResource.getLatestVersion(wid))
      .set(WORKFLOW_EXECUTIONS.UID, testUser.getUid)
      .set(WORKFLOW_EXECUTIONS.LOG_LOCATION, "bogus://not-a-vfs-uri")
      .execute()

    workflowResource.deleteWorkflow(WorkflowIDs(List(wid)), sessionUser1)

    assert(workflowNamesOf(sessionUser1).isEmpty)
  }

  /**
    * An execution of workflow `wid` with a log table and the result table of a port, in its
    * namespace, as the Dashboard service makes it; its id is given, so the namespace is this
    * suite's own. It is open, unless it is to be `closed`. Returns its tables.
    */
  private def executionWithTables(wid: Integer, eid: Int, closed: Boolean = false): Seq[URI] = {
    getDSLContext
      .insertInto(WORKFLOW_EXECUTIONS)
      .set(WORKFLOW_EXECUTIONS.EID, Integer.valueOf(eid))
      .set(WORKFLOW_EXECUTIONS.VID, WorkflowVersionResource.getLatestVersion(wid))
      .set(WORKFLOW_EXECUTIONS.UID, testUser.getUid)
      .set(WORKFLOW_EXECUTIONS.OUTCOME, if (closed) Short.box(3.toShort) else null)
      .set(
        WORKFLOW_EXECUTIONS.ENDED_AT,
        if (closed) new Timestamp(System.currentTimeMillis()) else null
      )
      .execute()
    val (workflowId, executionId) =
      (WorkflowIdentity(wid.longValue()), ExecutionIdentity(eid.toLong))
    TestUtils.makeExecutionNamespace(eid.toLong)
    val log = ExecutionLogStore.logUri(workflowId, executionId, None)
    ExecutionLogStore.create(log, System.currentTimeMillis(), 30000L)
    val result = VFSURIFactory.resultURI(
      VFSURIFactory.createPortBaseURI(
        workflowId,
        executionId,
        GlobalPortIdentity(PhysicalOpIdentity(OperatorIdentity("scan"), "main"), PortIdentity())
      )
    )
    DocumentFactory.createDocument(result, Schema().add("line", AttributeType.STRING))
    Seq(log, result)
  }

  private def hasTable(uri: URI): Boolean = ExecutionTables.exists(uri)

  private def hasNamespace(eid: Long): Boolean =
    IcebergCatalogInstance
      .getInstance()
      .asInstanceOf[SupportsNamespaces]
      .namespaceExists(Namespace.of(ExecutionNamespace.of(eid)))

  /** Whether what execution `eid`'s token can do was ended. */
  private def revoked(eid: Long): Boolean =
    catalogAccess.management.deleted.contains(ExecutionCatalogAccess.userOf(eid))

  it should "drop every table of the deleted workflow's executions, open ones included, and no other's" in {
    val wid = seedWorkflow(sessionUser1, "tables-wf").workflow.wid
    val otherWid = seedWorkflow(sessionUser1, "tables-other-wf").workflow.wid
    val deleted =
      executionWithTables(wid, 951001, closed = true) ++ executionWithTables(wid, 951002)
    val kept = executionWithTables(otherWid, 951003)
    binariesDeletedFor.clear()
    try {
      workflowResource.deleteWorkflow(WorkflowIDs(List(wid)), sessionUser1)

      deleted.foreach(uri => assert(!hasTable(uri), s"$uri was not dropped"))
      kept.foreach(uri => assert(hasTable(uri), s"$uri was dropped"))
      // Their namespaces go with them, and so does what their tokens could do.
      Seq(951001L, 951002L).foreach { eid =>
        assert(!hasNamespace(eid), s"the namespace of execution $eid was not dropped")
        assert(revoked(eid), s"the token of execution $eid still works")
      }
      assert(hasNamespace(951003L) && !revoked(951003L))
      assert(binariesDeletedFor.asScala.toSet == Set(951001L, 951002L))
      assert(workflowNamesOf(sessionUser1) == List("tables-other-wf"))
    } finally expiry.dropAll(951003L)
  }

  it should "keep the tables of a workflow it refuses to delete" in {
    // testUser2's workflow, which testUser may not delete.
    val wid = seedWorkflow(sessionUser2, "tables-not-yours-wf").workflow.wid
    val tables = executionWithTables(wid, 951004)
    binariesDeletedFor.clear()
    try {
      assertThrows[ForbiddenException](
        workflowResource.deleteWorkflow(WorkflowIDs(List(wid)), sessionUser1)
      )

      assert(workflowNamesOf(sessionUser2).contains("tables-not-yours-wf"))
      tables.foreach(uri => assert(hasTable(uri), s"$uri was dropped"))
      assert(binariesDeletedFor.isEmpty)
    } finally expiry.dropAll(951004L)
  }

  it should "drop no table of a workflow listed beside one it refuses to delete" in {
    val own = seedWorkflow(sessionUser1, "tables-own-wf").workflow.wid
    val notYours = seedWorkflow(sessionUser2, "tables-refused-wf").workflow.wid
    val tables = executionWithTables(own, 951005, closed = true)
    binariesDeletedFor.clear()
    try {
      assertThrows[ForbiddenException](
        workflowResource.deleteWorkflow(WorkflowIDs(List(own, notYours)), sessionUser1)
      )

      assert(workflowNamesOf(sessionUser1) == List("tables-own-wf"))
      tables.foreach(uri => assert(hasTable(uri), s"$uri was dropped"))
      assert(binariesDeletedFor.isEmpty)
    } finally expiry.dropAll(951005L)
  }

  it should "keep the workflow, to find its tables by, when a table cannot be dropped" in {
    val lakeDown = new IllegalStateException("the lake is out of reach")
    val failing = new WorkflowResource(
      new ExecutionExpiry(
        warehousesEnabled = false,
        deleteBinaries = _ => throw lakeDown,
        access = catalogAccess
      )
    )
    val wid = seedWorkflow(sessionUser1, "tables-undroppable-wf").workflow.wid
    executionWithTables(wid, 951006, closed = true)
    try {
      val thrown = intercept[WebApplicationException](
        failing.deleteWorkflow(WorkflowIDs(List(wid)), sessionUser1)
      )

      assert(thrown.getCause eq lakeDown)
      assert(workflowNamesOf(sessionUser1) == List("tables-undroppable-wf"))
      assert(
        getDSLContext.fetchExists(
          WORKFLOW_EXECUTIONS,
          WORKFLOW_EXECUTIONS.EID.eq(Integer.valueOf(951006))
        )
      )
    } finally expiry.dropAll(951006L)
  }

  // ---------------------------------------------------------------------------
  // Form View: the per-workflow default view (canvas or form).
  // ---------------------------------------------------------------------------

  // A copy gives each node of the content a new id, so these use a workflow's content.
  private val contentWithOperators = contentWith("Limit-operator-1", "Limit")

  /** Persist a fresh workflow owned by user 1 and return its wid. */
  private def persistFreshWorkflow(
      name: String,
      content: String = contentWithOperators
  ): Integer =
    workflowResource
      .persistWorkflow(WorkflowEntry(name = name, content = content), sessionUser1)
      .wid

  private def defaultView(wid: Integer): DefaultViewEnum =
    getDSLContext
      .select(WORKFLOW.DEFAULT_VIEW)
      .from(WORKFLOW)
      .where(WORKFLOW.WID.eq(wid))
      .fetchOne()
      .value1()

  private def contentOf(wid: Integer): String =
    getDSLContext
      .select(WORKFLOW.CONTENT)
      .from(WORKFLOW)
      .where(WORKFLOW.WID.eq(wid))
      .fetchOne()
      .value1()

  private def lastModifiedOf(wid: Integer): Timestamp =
    getDSLContext
      .select(WORKFLOW.LAST_MODIFIED_TIME)
      .from(WORKFLOW)
      .where(WORKFLOW.WID.eq(wid))
      .fetchOne()
      .value1()

  "/set-default-view API" should "switch the default view to form and back to canvas" in {
    val wid = persistFreshWorkflow("param_toggle")
    assert(defaultView(wid) == DefaultViewEnum.CANVAS, "a new workflow must default to the canvas")

    workflowResource.setDefaultView(wid, DefaultViewRequest("FORM"), sessionUser1)
    assert(defaultView(wid) == DefaultViewEnum.FORM)

    workflowResource.setDefaultView(wid, DefaultViewRequest("CANVAS"), sessionUser1)
    assert(defaultView(wid) == DefaultViewEnum.CANVAS)
  }

  it should "reject a user without write access" in {
    val wid = persistFreshWorkflow("param_no_access")

    assertThrows[ForbiddenException] {
      workflowResource.setDefaultView(wid, DefaultViewRequest("FORM"), sessionUser2)
    }
    assert(defaultView(wid) == DefaultViewEnum.CANVAS)
  }

  it should "reject an invalid or missing view value" in {
    val wid = persistFreshWorkflow("param_invalid")

    assertThrows[BadRequestException] {
      workflowResource.setDefaultView(wid, DefaultViewRequest("SIDEBAR"), sessionUser1)
    }
    // A missing/null body value must be a 400, not a 500 (lookupLiteral returns null, not NPE).
    assertThrows[BadRequestException] {
      workflowResource.setDefaultView(wid, DefaultViewRequest(null), sessionUser1)
    }
    assert(defaultView(wid) == DefaultViewEnum.CANVAS)
  }

  // A plain save (persistWorkflow) only writes name, description and content -- never
  // `default_view`, so saving the canvas must not reset the default view. The edit payload mirrors
  // what the frontend sends.
  it should "survive a subsequent save of the workflow" in {
    val wid = persistFreshWorkflow("param_survives_save")
    workflowResource.setDefaultView(wid, DefaultViewRequest("FORM"), sessionUser1)

    val edit = WorkflowEntry(
      wid = wid,
      name = "param_survives_save_edited",
      content = emptyContent
    )
    workflowResource.persistWorkflow(edit, sessionUser1)

    assert(
      defaultView(wid) == DefaultViewEnum.FORM,
      "saving the canvas must not reset the default view"
    )
  }

  // The frontend feeds the saved row back as its metadata, where the publish flag has another
  // name, so the very next autosave arrives with isPublic unset. A save must neither fail on that
  // (the column is NOT NULL, and writing the null made every second save a 500) nor rewrite the
  // flag: publishing is /public and /private's job alone.
  "/persist API" should "neither fail nor change is_public when the save carries no flag" in {
    val wid = persistFreshWorkflow("persist_keeps_public")
    workflowResource.makePublic(wid, sessionUser1)

    // isPublic deliberately left null, exactly as the frontend's second save sends it
    val edit = WorkflowEntry(
      wid = wid,
      name = "persist_keeps_public_edited",
      content = emptyContent
    )
    assert(edit.isPublic == null)
    val saved = workflowResource.persistWorkflow(edit, sessionUser1)

    assert(saved.name == "persist_keeps_public_edited")
    assert(saved.isPublic, "a plain save must not touch the publish flag")
  }

  it should "not un-publish a workflow when the save says isPublic = false" in {
    val wid = persistFreshWorkflow("persist_ignores_flag")
    workflowResource.makePublic(wid, sessionUser1)

    val edit = WorkflowEntry(
      wid = wid,
      name = "persist_ignores_flag_edited",
      content = emptyContent,
      isPublic = false
    )
    val saved = workflowResource.persistWorkflow(edit, sessionUser1)

    assert(saved.isPublic, "a stale flag on a save must not un-publish the workflow")
  }

  // A biologist's path is hub -> clone -> use, so a copy has to stay usable.
  it should "be inherited by a duplicated workflow" in {
    val wid = persistFreshWorkflow("param_source")
    workflowResource.setDefaultView(wid, DefaultViewRequest("FORM"), sessionUser1)

    val copies = workflowResource.duplicateWorkflow(WorkflowIDs(List(wid)), sessionUser1)

    assert(copies.length == 1)
    assert(
      defaultView(copies.head.workflow.wid) == DefaultViewEnum.FORM,
      "the copy must keep the preference"
    )
  }

  // The hub's clone button goes through cloneWorkflow (not duplicateWorkflow); a cloned
  // form-default workflow must stay form-default so the copy opens straight into its form.
  it should "be inherited by a workflow cloned through cloneWorkflow" in {
    val wid =
      seedWorkflow(sessionUser1, "clone-formview-src", "d", contentWithOperator).workflow.wid
    workflowResource.makePublic(wid, sessionUser1)
    workflowResource.setDefaultView(wid, DefaultViewRequest("FORM"), sessionUser1)

    val newWid = workflowResource.cloneWorkflow(wid, sessionUser2, cloneRequest)

    assert(defaultView(newWid) == DefaultViewEnum.FORM, "the clone must keep the default view")
  }

  // Both views load a workflow through this endpoint, and the client needs the default view
  // to know which one to open first. Leaving the value out of the payload left the client
  // guessing, so it is worth pinning down.
  it should "be reported by the endpoint both views load through" in {
    val wid = persistFreshWorkflow("param_retrieve")
    assert(
      workflowResource.retrieveWorkflow(wid, sessionUser1).defaultView == DefaultViewEnum.CANVAS
    )

    workflowResource.setDefaultView(wid, DefaultViewRequest("FORM"), sessionUser1)

    assert(workflowResource.retrieveWorkflow(wid, sessionUser1).defaultView == DefaultViewEnum.FORM)
  }

  it should "leave a duplicate of a plain workflow defaulting to the canvas" in {
    val wid = persistFreshWorkflow("plain_source")

    val copies = workflowResource.duplicateWorkflow(WorkflowIDs(List(wid)), sessionUser1)

    assert(copies.length == 1)
    assert(defaultView(copies.head.workflow.wid) == DefaultViewEnum.CANVAS)
  }

  // Setting the preference updates only its own column, so a mere change must not bump the
  // workflow's last-modified time (which would reorder the dashboard's "recent" listing).
  it should "not change last_modified_time when the default view is set" in {
    val wid = persistFreshWorkflow("param_mtime")
    val before = lastModifiedOf(wid)

    workflowResource.setDefaultView(wid, DefaultViewRequest("FORM"), sessionUser1)
    assert(
      lastModifiedOf(wid) == before,
      "setting the default view must not bump last_modified_time"
    )

    workflowResource.setDefaultView(wid, DefaultViewRequest("CANVAS"), sessionUser1)
    assert(lastModifiedOf(wid) == before, "setting it back must not bump last_modified_time")
  }

  // The dashboard listing (GET /workflow/list) selects specific columns, so it has to include
  // default_view explicitly or every listed workflow would report the POJO default (null).
  it should "be reported by the workflow listing endpoint" in {
    val wid = persistFreshWorkflow("param_list")
    workflowResource.setDefaultView(wid, DefaultViewRequest("FORM"), sessionUser1)

    val listed =
      workflowResource.retrieveWorkflowsBySessionUser(sessionUser1).find(_.workflow.wid == wid)

    assert(listed.isDefined)
    assert(
      listed.get.workflow.defaultView == DefaultViewEnum.FORM,
      "the listing must carry the default view"
    )
  }

  // The hub loads a public workflow through retrievePublicWorkflow, and a clone opens
  // straight into the form only when that response says the source defaults to the form.
  it should "be reported by retrievePublicWorkflow for a public workflow" in {
    val wid = workflowResource
      .persistWorkflow(
        WorkflowEntry(
          name = "param_public_retrieve",
          content = contentWithOperators,
          isPublic = true
        ),
        sessionUser1
      )
      .wid

    assert(workflowResource.retrievePublicWorkflow(wid).defaultView == DefaultViewEnum.CANVAS)

    workflowResource.setDefaultView(wid, DefaultViewRequest("FORM"), sessionUser1)

    assert(workflowResource.retrievePublicWorkflow(wid).defaultView == DefaultViewEnum.FORM)
  }

  // Switching the default back to canvas only changes the preference; the author's setup lives
  // in content under `formBinding` and must survive so switching back to form restores it.
  it should "keep the form definition in content when the default view is set back to canvas" in {
    val withBinding =
      contentWith(
        "Limit-operator-1",
        "Limit",
        ""","formBinding":{"exposed":["Limit-operator-1"]}"""
      )
    val wid = persistFreshWorkflow("param_keep_def", withBinding)
    workflowResource.setDefaultView(wid, DefaultViewRequest("FORM"), sessionUser1)

    workflowResource.setDefaultView(wid, DefaultViewRequest("CANVAS"), sessionUser1)

    assert(defaultView(wid) == DefaultViewEnum.CANVAS)
    assert(
      contentOf(wid).contains("formBinding"),
      "switching back to canvas must not erase the form definition"
    )
  }

  // testUser and testUser2 have uids 1 and 2, inside the default Integer autoboxing cache,
  // where comparing two boxed Integers by reference happens to agree with comparing them by
  // value: so this case has an owner whose uid is outside it.
  "WorkflowResource.retrieveWorkflowsBySessionUser" should "set isOwner for an owner whose uid is outside the Integer cache" in {
    val owner = new User
    owner.setUid(Integer.valueOf(1001))
    owner.setName("large_uid_owner")
    owner.setRole(UserRoleEnum.REGULAR)
    new UserDao(getDSLContext.configuration()).insert(owner)
    val ownerSession = new SessionUser(owner)

    val wid = seedWorkflow(ownerSession, "wf_of_large_uid_user").workflow.wid
    try {
      val own = workflowResource.retrieveWorkflowsBySessionUser(ownerSession)
      assert(own.map(_.workflow.wid) == List(wid))
      assert(own.head.ownerId == owner.getUid)
      assert(own.head.isOwner, "the owner's own listing must report isOwner")

      // A reader with the same workflow in their listing is not its owner.
      grantAccess(wid, testUser, PrivilegeEnum.READ)
      val shared = workflowResource.retrieveWorkflowsBySessionUser(sessionUser1)
      assert(shared.exists(_.workflow.wid == wid))
      assert(!shared.find(_.workflow.wid == wid).get.isOwner)
    } finally {
      // afterEach only clears testUser's and testUser2's own workflows.
      workflowResource.deleteWorkflow(WorkflowIDs(List(wid)), ownerSession)
    }
  }

}
