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

import org.apache.texera.dao.{DatabaseFlatSpec, ResourceFixtures}
import org.apache.texera.dao.jooq.generated.Tables.{RESOURCE, RESOURCE_ACCESS}
import org.apache.texera.dao.jooq.generated.enums.UserRoleEnum
import org.apache.texera.dao.jooq.generated.tables.pojos.User
import org.apache.texera.web.resource.dashboard.DashboardResource.SearchQueryParams
import org.apache.texera.web.resource.dashboard.DatasetSearchQueryBuilder
import org.apache.texera.dao.jooq.generated.tables.daos.UserDao
import org.apache.texera.dao.jooq.generated.enums.PrivilegeEnum
import java.time.OffsetDateTime
import org.apache.texera.web.resource.dashboard.SearchQueryBuilder.DATASET_RESOURCE_TYPE

class DatasetResourceSpec
    extends DatabaseFlatSpec(cleanupBeforeEach = false, cleanupAfterEach = true) {

  // An example creation time to test Account Creation Time attribute
  private val exampleCreationTime: OffsetDateTime =
    OffsetDateTime.parse("2025-01-01T00:00:00Z")

  private def seededUser(uid: Int, name: String, role: UserRoleEnum, comment: String): User = {
    val user = new User
    user.setUid(uid)
    user.setName(name)
    user.setRole(role)
    user.setEmail(s"$name@mail.com")
    user.setComment(comment)
    user.setAccountCreationTime(exampleCreationTime)
    user
  }

  private val ownerUser = seededUser(1, "owner_user", UserRoleEnum.ADMIN, "test_comment")
  private val testUser = seededUser(2, "test_user", UserRoleEnum.REGULAR, "test_comment2")

  /** The test dataset: the owner user's, and public. @return its did */
  private def insertTestDataset(): Integer =
    ResourceFixtures.dataset(
      getDSLContext,
      ownerUser.getUid,
      name = "test_dataset1",
      description = "keyword_in_dataset_description",
      isPublic = true,
      did = Integer.valueOf(1)
    )

  private lazy val userDao = new UserDao(getDSLContext.configuration())

  override protected def onBeforeAll(): Unit = {
    userDao.insert(ownerUser)
    userDao.insert(testUser)
  }

  override protected def cleanup(): Unit = {
    // Every dataset of the owner: its own row and its access list go with its resource row.
    getDSLContext.deleteFrom(RESOURCE).where(RESOURCE.OWNER_UID.eq(ownerUser.getUid())).execute()
  }

  "User.accountCreationTime" should "be persisted and retrievable via UserDao" in {
    val u1 = userDao.fetchOneByUid(Integer.valueOf(1))
    val u2 = userDao.fetchOneByUid(Integer.valueOf(2))

    assert(u1.getAccountCreationTime != null)
    assert(u2.getAccountCreationTime != null)

    assert(u1.getAccountCreationTime.isEqual(exampleCreationTime))
    assert(u2.getAccountCreationTime.isEqual(exampleCreationTime))
  }

  it should "remain unchanged when updating unrelated fields" in {
    val u1 = userDao.fetchOneByUid(Integer.valueOf(1))
    val originalTime = u1.getAccountCreationTime

    u1.setComment("updated_comment")
    userDao.update(u1)

    val test_u1 = userDao.fetchOneByUid(Integer.valueOf(1))
    assert(test_u1.getAccountCreationTime.isEqual(originalTime))
  }

  "DatasetResource /owner view" should "get deduplicated datasets created by owner and shared publicly" in {
    // Only metadatas of dataset and the user is maintained - no dataset is actually created in LakeFS
    // Create dataset. Its owner may write it by owning it, with no row in its access list.
    val did = insertTestDataset()
    assert(getDSLContext.fetchCount(RESOURCE_ACCESS, RESOURCE_ACCESS.RID.eq(did)) == 0)

    // Build the query - bypasses DashboarResource
    val query =
      DatasetSearchQueryBuilder.constructQuery(
        ownerUser.getUid,
        SearchQueryParams(resourceType = DATASET_RESOURCE_TYPE),
        includePublic = true
      )
    // Assert the length of returned dataset
    val datasetEntryList = getDSLContext.fetch(query)
    assert(datasetEntryList.size() == 1)

    // A row of the owner's own in the access list, which no request makes, lists it no second time.
    ResourceFixtures.share(getDSLContext, did, ownerUser.getUid, PrivilegeEnum.WRITE)
    assert(getDSLContext.fetch(query).size() == 1)
  }

  "/search API" should "deduplicate datasets shared both publicly and explicitly with NON-WRITE permissions" in {
    // Only metadatas of dataset and the user is maintained - no dataset is actually created in LakeFS
    // Create dataset
    val did = insertTestDataset()

    ResourceFixtures.share(getDSLContext, did, testUser.getUid, PrivilegeEnum.READ)

    // Build the query
    val query =
      DatasetSearchQueryBuilder.constructQuery(
        testUser.getUid,
        SearchQueryParams(resourceType = DATASET_RESOURCE_TYPE),
        includePublic = true
      )
    // Assert the length of returned dataset
    val datasetEntryList = getDSLContext.fetch(query)
    assert(datasetEntryList.size() == 1)
  }
}
