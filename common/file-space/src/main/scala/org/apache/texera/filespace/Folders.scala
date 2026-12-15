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

package org.apache.texera.filespace

import java.nio.file.attribute.PosixFilePermissions
import java.nio.file.{Files, LinkOption, Path}
import scala.jdk.CollectionConverters._
import scala.util.Using

/** Folders of the file space, handled without following a link out of them. */
object Folders {

  private val Writable = PosixFilePermissions.fromString("rwx------")

  /** The names in `folder`. */
  def names(folder: Path): Seq[String] =
    Using.resource(Files.newDirectoryStream(folder))(_.asScala.map(_.getFileName.toString).toList)

  /**
    * Removes `top` and all under it, the folders that cannot be written or listed too. No link
    * is followed: a link is removed, and what it leads to is left. A path that is not there is
    * left as it is.
    *
    * Nothing else may write under `top` meanwhile: a folder changed for a link between the
    * look and the listing would be followed.
    */
  def remove(top: Path): Unit =
    if (Files.isDirectory(top, LinkOption.NOFOLLOW_LINKS)) {
      // What is in a folder is listed, and removed, by the rights of the folder.
      Files.setPosixFilePermissions(top, Writable)
      names(top).foreach(name => remove(top.resolve(name)))
      Files.delete(top)
    } else {
      Files.deleteIfExists(top)
    }
}
