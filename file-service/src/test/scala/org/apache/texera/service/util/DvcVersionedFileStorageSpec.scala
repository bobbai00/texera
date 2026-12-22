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

package org.apache.texera.service.util

import org.apache.texera.amber.core.storage.util.{DvcStorageClient, VersionedFileStorageClient}
import org.apache.texera.common.config.StorageConfig

import java.nio.file.{Files, Path, Paths}
import scala.jdk.StreamConverters._
import scala.util.Using

/**
  * [[VersionedFileStorageClientBehaviors]] on [[DvcStorageClient]], followed by what it leaves on
  * the disk and in the bucket. Needs the `dvc` command, which STORAGE_DVC_EXECUTABLE names.
  */
class DvcVersionedFileStorageSpec extends VersionedFileStorageClientBehaviors {
  override protected def withDvc: Boolean = true
  override protected def storage: VersionedFileStorageClient = DvcStorageClient
  override protected def bucketName: String = StorageConfig.dvcBucketName
  override protected def versionHashPattern: String = "[0-9a-f]{40}"

  private def repositories: Path = Paths.get(StorageConfig.dvcRepositoriesPath)

  private def entriesOf(repo: String): Set[String] =
    Using.resource(Files.walk(repositories.resolve(repo).resolve("files"))) { paths =>
      paths
        .toScala(Iterator)
        .filter(Files.isRegularFile(_))
        .map(path => repositories.resolve(repo).relativize(path).toString)
        .toSet
    }

  "the disk" should "hold one entry per file, and none of a deleted repository" in {
    val repo = newRepo()
    stage(repo, "folder/a.txt", "a")
    stage(repo, "b.txt", "b")
    storage.createCommit(repo, "v1")
    entriesOf(repo) shouldBe Set("files/folder/a.txt.dvc", "files/b.txt.dvc")

    storage.deleteRepo(repo)

    Files.exists(repositories.resolve(repo)) shouldBe false
  }

  "the bucket" should "keep no object of an upload once DVC has the file" in {
    val repo = newRepo()
    stage(repo, "a.txt", "a")
    S3StorageClient.directoryExists(bucketName, s"$repo/uploads") shouldBe false
  }

  "a path that leaves the repository" should "be refused with status 400" in {
    val repo = newRepo()
    statusOf(stage(repo, "../../elsewhere/a.txt", "a")) shouldBe 400
    statusOf(storage.getFileSize(repo, "main", "../../elsewhere/a.txt")) shouldBe 400
  }
}
