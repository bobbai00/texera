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

package org.apache.texera.catalog

import org.apache.texera.dao.SqlServer
import org.apache.texera.dao.jooq.generated.Tables.WORKFLOW
import org.apache.texera.dao.jooq.generated.enums.ResourceKindEnum
import org.apache.texera.resource.{Refusal, Resources}
import org.jooq.DSLContext

/**
  * The sessions: a shared piece of the resource graph, where people and agents work together
  * (design/session.md). A session is a resource of the kind SESSION, with no table of its own.
  * Its draft is kept, for now, as the row of the workflow table with the session's own rid: the
  * workflow document that its room fills and saves, and that the Dashboard Service opens, saves
  * and executes as it does a workflow's.
  */
object Sessions {

  /**
    * The draft of a new session: a workflow with nothing on it, as the React app writes one
    * (`emptyContent` in lib/workflow/model.ts), with the settings WorkflowSettings.scala defaults to.
    * Its first version is made by its first save.
    */
  val EmptyDraft: String =
    """{"operators":[],"operatorPositions":{},"links":[],"commentBoxes":[],"settings":{"dataTransferBatchSize":400}}"""

  /**
    * Makes a session owned by `creator`, with an empty draft, in one transaction.
    *
    * @param project the project the request names for it, if any (see [[Resources.create]])
    * @return its rid, or why the resource library does not make it
    */
  def create(
      ctx: DSLContext,
      creator: Integer,
      name: String,
      description: Option[String],
      project: Option[Integer]
  ): Either[Refusal, Integer] =
    SqlServer.withTransaction(ctx) { tx =>
      Resources
        .tryCreate(
          tx,
          ResourceKindEnum.SESSION,
          name,
          creator,
          description,
          project = project
        )
        .map { rid =>
          tx.insertInto(WORKFLOW)
            .set(WORKFLOW.WID, rid)
            .set(WORKFLOW.CONTENT, EmptyDraft)
            .execute()
          rid
        }
    }
}
