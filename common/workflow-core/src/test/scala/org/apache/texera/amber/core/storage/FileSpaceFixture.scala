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

import org.apache.texera.filespace.{FileSpace, Folders, VersionPlace, VersionedFolders}

import java.nio.charset.StandardCharsets.UTF_8
import java.nio.file.{Files, Path}
import java.util.UUID

/**
  * A file space in a temporary folder, with the versions a test publishes in it as the file
  * service publishes one: staged, built into the version's folder, its manifest written beside
  * it. For the specs of what reads the space.
  */
final class FileSpaceFixture extends AutoCloseable {

  /** The space's root, as a service that has it mounted sees it. */
  val root: Path = Files.createTempDirectory("texera-file-space-")

  private val space = FileSpace.open(root)

  /**
    * Publishes `files`, each a path in the version and what the file says, as version `version`
    * of the dataset or model `id`: a version of its own, built on none before it.
    *
    * @return the version's place
    */
  def publish(
      resourceType: ResourceType.Value,
      id: Int,
      version: Int,
      files: (String, String)*
  ): VersionPlace = {
    val folders = resourceType match {
      case ResourceType.Dataset => VersionedFolders.datasets(space)
      case ResourceType.Model   => VersionedFolders.models(space)
    }
    files.foreach {
      case (path, said) =>
        // Received whole, as an upload leaves a file: in staging, not yet at a path.
        val received = space.staging.resolve(s"received-${UUID.randomUUID()}")
        Files.write(received, said.getBytes(UTF_8))
        folders.stage(id, path, received)
    }
    folders.publish(id, None, version)
    folders.settle(id, version)
    VersionedFile.placeOf(resourceType, id, version)
  }

  /** Removes the space, and all that was published in it. */
  override def close(): Unit = Folders.remove(root)
}
