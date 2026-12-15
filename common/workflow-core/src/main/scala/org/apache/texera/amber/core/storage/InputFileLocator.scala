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

import java.net.URI

/**
  * Says where the files a plan's operators read are in the file space (design/file-space.md),
  * when the plan is made to run. A plan carries each file's place, so the computing unit is
  * given its files, and reads them, without a lookup.
  *
  * A locator checks no access: it locates whatever file it is handed. It is to be handed only
  * files a [[ScanFileResolver]] resolved for the plan's user, which is where access is checked.
  * A file a [[DatasetVersionLister]] listed needs no locator: its listing says where it is.
  */
trait InputFileLocator {

  /**
    * The place in the file space of the file at `fileUri`, a URI a [[ScanFileResolver]]
    * resolved a name to: `datasets/7/3/raw/visits.csv`.
    *
    * @throws org.apache.commons.vfs2.FileNotFoundException if there is no such file
    */
  def locate(fileUri: URI): String
}
