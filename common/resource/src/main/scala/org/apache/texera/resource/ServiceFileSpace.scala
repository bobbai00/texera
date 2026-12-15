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

import org.apache.texera.filespace.FileSpace
import org.jooq.DSLContext

import java.nio.file.Path

/** The file space of the deployment, as this service has it: all of it, as one mount. */
object ServiceFileSpace {

  /**
    * Opens the deployment's file space when it has one, and ties it to this service's
    * database, or checks that it is (design/file-space.md): the folder's layout is made, and a
    * folder that cannot hold the file space, or holds another database's, is refused, so the
    * service does not start on it.
    *
    * @param provider the profile of the storage that provides the space (file-space.provider):
    *                 None for a deployment without one, where nothing is opened
    * @param root     where this service has the space mounted (file-space.root)
    * @throws org.apache.texera.filespace.FileSpaceException if the folder is refused, with why
    */
  def open(provider: Option[String], root: Path, ctx: DSLContext): Option[FileSpace] =
    provider.map(_ => open(root, ctx))

  /**
    * Opens the file space at `root` and ties it to this service's database, or checks that it
    * is: for a service that keeps its files there, whatever provides the space.
    *
    * @param root where this service has the space mounted (file-space.root)
    * @throws org.apache.texera.filespace.FileSpaceException if the folder is refused, with why
    */
  def open(root: Path, ctx: DSLContext): FileSpace = {
    val opened = FileSpace.open(root)
    opened.tie(new FileSpace.Database {
      override def space: Option[String] = FileSpaceId.of(ctx)
      override def claim(id: String): String = FileSpaceId.claim(ctx, id)
    })
    opened
  }
}
