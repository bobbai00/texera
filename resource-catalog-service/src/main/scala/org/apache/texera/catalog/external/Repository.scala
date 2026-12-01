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

package org.apache.texera.catalog.external

/**
  * A repository as its provider has it at one revision: what an external resource keeps of it.
  *
  * @param url         its address, as the provider spells it: https://github.com/<owner>/<name>
  * @param description None when it has none
  * @param revision    the commit it is pinned at
  * @param ref         the branch or tag whose head [[revision]] is; None when the address named
  *                    the commit itself
  * @param files       the files at [[revision]], in the order of their paths
  * @param truncated   whether the provider listed fewer files than [[revision]] holds
  */
final case class Repository(
    url: String,
    name: String,
    description: Option[String],
    revision: String,
    ref: Option[String],
    files: Seq[Repository.File],
    truncated: Boolean
)

object Repository {

  /** A file at a revision: its path from the repository's root, and its size in bytes. */
  final case class File(path: String, size: Long)
}
