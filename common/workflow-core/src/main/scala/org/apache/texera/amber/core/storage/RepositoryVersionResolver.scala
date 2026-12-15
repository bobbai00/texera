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

package org.apache.texera.amber.core.storage

import org.apache.texera.amber.core.executor.InputVersion

object RepositoryVersionResolver {

  /** The resolver of the versions user `uid` may read, by the catalog's rows. */
  def forUser(uid: Integer): RepositoryVersionResolver =
    versionPath => FileResolver.resolveInputVersion(versionPath, uid)
}

/**
  * Pins a dataset or model version that the code of an operator names, by its version path, to
  * where the version is in the file space (design/file-space.md). The computing unit that runs
  * the plan is given the whole version, and the code reads it as a folder.
  */
trait RepositoryVersionResolver {

  /**
    * @param versionPath /<dataset|model>/ownerEmail/resourceName/versionName
    * @return the version, under that path with its kind in front, and with its place in the
    *         file space: `datasets/7/3`
    * @throws org.apache.commons.vfs2.FileNotFoundException if the path names no version this
    *                                                       resolver's user may read
    */
  def resolve(versionPath: String): InputVersion
}
