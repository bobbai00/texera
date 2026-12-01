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

package org.apache.texera.resource

import org.apache.texera.dao.jooq.generated.Tables.{DATASET, MODEL}
import org.jooq.DSLContext

import scala.jdk.CollectionConverters._

/**
  * The repositories that hold the files of datasets and models. A repository is asked for by
  * its name alone where files are served and mounted, so what it belongs to is looked up here.
  */
object Repositories {

  /**
    * The datasets and the models whose repository is named `repositoryName`: every match, so a
    * caller can refuse a name that is not exactly one resource's.
    *
    * @return the ids of the datasets, and the ids of the models
    */
  def idsOf(ctx: DSLContext, repositoryName: String): (List[Integer], List[Integer]) = {
    val datasetIds = ctx
      .select(DATASET.DID)
      .from(DATASET)
      .where(DATASET.REPOSITORY_NAME.eq(repositoryName))
      .fetch(DATASET.DID)
    val modelIds = ctx
      .select(MODEL.MID)
      .from(MODEL)
      .where(MODEL.REPOSITORY_NAME.eq(repositoryName))
      .fetch(MODEL.MID)
    (datasetIds.asScala.toList, modelIds.asScala.toList)
  }
}
