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

package org.apache.texera.web.service.execution

import org.apache.texera.web.service.execution.RecordingFileService.Attached

import java.util.concurrent.CopyOnWriteArrayList
import scala.concurrent.duration.FiniteDuration
import scala.jdk.CollectionConverters._

object RecordingFileService {

  /**
    * What the Dashboard service asked the file service to give a computing unit.
    *
    * @param places        the files, each by its place in the file space
    * @param versions      the versions given whole, each by its place in the file space
    * @param authorization the `Authorization` header the request carried
    * @param deadline      how long the file service was given to answer
    */
  final case class Attached(
      cuid: Int,
      places: Seq[String],
      versions: Seq[String],
      authorization: String,
      deadline: FiniteDuration
  )
}

/**
  * A file service that keeps what the Dashboard service asks it to give a computing unit, and
  * does `outcome`: the file service's side of a create, for a suite that runs no file service.
  * It gives nothing. A unit of a suite reads its files in the fixture's folder
  * (`FixtureInputs.unitFolder`), which has every file of the local disk at a place.
  *
  * @param outcome what the service does when asked, at each attach: nothing for files given,
  *                or the failure its client throws ([[FileServiceClient.AttachRefused]],
  *                [[FileServiceClient.AttachUnanswered]])
  */
class RecordingFileService(outcome: => Unit = ()) extends FileServiceClient {

  private val asked = new CopyOnWriteArrayList[Attached]()

  /** What was asked for, in the order it was. */
  def attaches: Seq[Attached] = asked.asScala.toSeq

  override def attach(
      cuid: Int,
      files: Seq[String],
      versions: Seq[String],
      authorization: String,
      deadline: FiniteDuration
  ): Unit = {
    asked.add(Attached(cuid, files, versions, authorization, deadline))
    outcome
  }
}
