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

/**
  * Pins a dataset or model version, named by its version path, to the repository commit a
  * computing unit has it at ([[org.apache.texera.amber.core.workflow.RepositoryMounts]]).
  *
  * No deployment has one: a computing unit is given the files its scans read and no folder of
  * a dataset or of a model, so a compile for a run is made with none (design/file-space.md).
  */
trait RepositoryVersionResolver {

  /**
    * @param versionPath /<dataset|model>/ownerEmail/resourceName/versionName
    * @return the repository name and the commit hash of that version
    * @throws org.apache.commons.vfs2.FileNotFoundException if the path names no version this
    *                                                       resolver's user may read
    */
  def resolve(versionPath: String): (String, String)
}
