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

package org.apache.texera.web.resource.dashboard.user.dataset.utils

import org.apache.texera.amber.core.storage.Datasets
import org.apache.texera.dao.SqlServer
import org.apache.texera.dao.jooq.generated.Tables.{DATASET, RESOURCE}
import org.apache.texera.web.resource.dashboard.user.quota.UserQuotaResource.DatasetQuota

import scala.jdk.CollectionConverters._

object DatasetStatisticsUtils {
  private def context =
    SqlServer
      .getInstance()
      .createDSLContext()
  // this function returns the datasets that belong to the user
  def getUserCreatedDatasets(uid: Integer): List[DatasetQuota] = {
    val result = context
      .select(
        DATASET.DID,
        RESOURCE.NAME,
        RESOURCE.CREATION_TIME
      )
      .from(Datasets.joined)
      .where(RESOURCE.OWNER_UID.eq(uid))
      .fetch()

    result.asScala
      .map(record =>
        DatasetQuota(
          did = record.getValue(DATASET.DID),
          name = record.getValue(RESOURCE.NAME),
          creationTime = record.getValue(RESOURCE.CREATION_TIME).getTime,
          // we disabled the size calculation due to the switch of dataset implementation
          size = 0
        )
      )
      .toList
  }
}
