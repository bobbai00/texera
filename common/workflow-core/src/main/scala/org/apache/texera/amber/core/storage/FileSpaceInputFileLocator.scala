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

import org.apache.commons.vfs2.FileNotFoundException
import org.apache.texera.common.config.FileSpaceConfig

import java.net.URI
import java.nio.file.LinkOption.NOFOLLOW_LINKS
import java.nio.file.{Files, Path, Paths}

object FileSpaceInputFileLocator {

  /** The locator of this deployment: over the file space where this service has it mounted. */
  lazy val forDeployment: FileSpaceInputFileLocator =
    new FileSpaceInputFileLocator(Paths.get(FileSpaceConfig.root))
}

/**
  * Says where the file space keeps the files of datasets and of models: a file a resolver
  * resolved is at its place, when its version has it. It reads the space, and writes nothing.
  *
  * @param root the file space's root, as this service has it mounted
  */
class FileSpaceInputFileLocator(val root: Path) extends InputFileLocator {

  /**
    * @param fileUri {dataset|model}:///{id}/{version}/{file}, as `FileResolver` resolves a
    *                file's name
    * @throws IllegalStateException if the version has no folder under `root`: the resolver
    *                               found its row, so the file space is not what is mounted there
    */
  override def locate(fileUri: URI): String = {
    val file =
      try VersionedFile.of(fileUri)
      catch {
        case _: IllegalArgumentException =>
          throw new UnsupportedOperationException(
            s"Unsupported URI: $fileUri for locating an input file"
          )
      }
    if (!Files.isRegularFile(file.in(root), NOFOLLOW_LINKS)) {
      if (!Files.isDirectory(file.versionPlace.in(root), NOFOLLOW_LINKS)) {
        throw new IllegalStateException(
          s"${file.versionPlace} is not in the file space at $root: is the file space mounted " +
            "there?"
        )
      }
      throw new FileNotFoundException(fileUri)
    }
    file.place
  }
}
