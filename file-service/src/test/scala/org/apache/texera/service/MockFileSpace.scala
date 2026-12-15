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

package org.apache.texera.service

import org.apache.texera.dao.jooq.generated.tables.DatasetVersion.DATASET_VERSION
import org.apache.texera.dao.jooq.generated.tables.ModelVersion.MODEL_VERSION
import org.apache.texera.dao.jooq.generated.tables.pojos.{DatasetVersion, ModelVersion}
import org.apache.texera.filespace.{FileSpace, Folders, Uploads, VersionManifest, VersionedFolders}
import org.apache.texera.resource.Versions
import org.apache.texera.service.util.FileSpaceInstance
import org.jooq.DSLContext
import org.scalatest.{BeforeAndAfterAll, Suite}

import java.io.ByteArrayInputStream
import java.nio.file.{Files, Path}
import java.util.UUID

/**
  * A file space for a spec, in a temporary folder of its own, as the file service opens one
  * when it starts (design/file-space.md): the spec's resources read and write it, and the spec
  * puts files into it as the service does, through the module.
  */
trait MockFileSpace extends BeforeAndAfterAll { self: Suite =>

  /** The folder the spec's file space is in. */
  lazy val fileSpaceRoot: Path = Files.createTempDirectory("texera-file-space-")

  lazy val fileSpace: FileSpace = FileSpace.open(fileSpaceRoot)

  def datasetFolders: VersionedFolders = VersionedFolders.datasets(fileSpace)
  def modelFolders: VersionedFolders = VersionedFolders.models(fileSpace)

  override protected def beforeAll(): Unit = {
    super.beforeAll()
    FileSpaceInstance.replaceInstance(fileSpace)
  }

  override protected def afterAll(): Unit =
    try {
      // What asks for the space after its spec fails where it asks, and writes into no folder
      // that is gone.
      FileSpaceInstance.withoutFileSpace(
        s"The file space of ${getClass.getSimpleName} was removed when the spec ended."
      )
      Folders.remove(fileSpaceRoot)
    } finally super.afterAll()

  /** Stages `bytes` at `path` for the next version of a resource, as a finished upload does. */
  def stageFile(folders: VersionedFolders, id: Int, path: String, bytes: Array[Byte]): Unit = {
    val uploads = new Uploads(folders)
    val upload = UUID.randomUUID().toString
    uploads.init(id, upload)
    uploads.writePart(id, upload, 0L, new ByteArrayInputStream(bytes))
    uploads.finish(id, upload, path, bytes.length.toLong)
  }

  /** Where the file staged at `path` for a resource is, by the layout the module documents. */
  def stagedFile(folders: VersionedFolders, id: Int, path: String): Path =
    fileSpace.staging.resolve(folders.kind).resolve(id.toString).resolve("files").resolve(path)

  /** The bytes staged at `path` for a resource: None when no file is staged there. */
  def stagedBytes(folders: VersionedFolders, id: Int, path: String): Option[Array[Byte]] =
    Some(stagedFile(folders, id, path)).filter(Files.isRegularFile(_)).map(Files.readAllBytes)

  /** Where the file of an upload of a resource is, by the layout the module documents. */
  def uploadFile(folders: VersionedFolders, id: Int, upload: String): Path =
    fileSpace.staging.resolve(folders.kind).resolve(id.toString).resolve("uploads").resolve(upload)

  /** The uploads of a resource that are neither finished nor aborted, by name. */
  def unfinishedUploads(folders: VersionedFolders, id: Int): Seq[String] =
    new Uploads(folders).list(id).map(_.upload)

  // The folder of the next version of a resource, from what is staged for it.
  private def publish(folders: VersionedFolders, id: Int, number: Int): VersionManifest =
    folders.publish(id, Option.when(number > 1)(number - 1), number)

  /**
    * Makes the next version of a dataset from what is staged for it, as the service does: the
    * version's folder, then its row, which says what the version holds.
    *
    * @param name the version's name: `v<number>` when none is given
    */
  def publishDatasetVersion(
      ctx: DSLContext,
      did: Integer,
      creatorUid: Integer,
      name: String = null
  ): DatasetVersion = {
    val number = Versions.next(ctx, did, DATASET_VERSION.DID, DATASET_VERSION.VNO)
    val manifest = publish(datasetFolders, did, number)
    val row = ctx.newRecord(DATASET_VERSION)
    row.setDid(did)
    row.setVno(number)
    row.setCreatorUid(creatorUid)
    row.setName(Option(name).getOrElse(s"v$number"))
    row.setVersionHash(manifest.digest)
    row.setFileCount(manifest.files.size)
    row.setSizeBytes(manifest.size)
    row.store()
    datasetFolders.settle(did, number)
    row.into(classOf[DatasetVersion])
  }

  /** Makes the next version of a model from what is staged for it: see [[publishDatasetVersion]]. */
  def publishModelVersion(
      ctx: DSLContext,
      mid: Integer,
      creatorUid: Integer,
      name: String = null
  ): ModelVersion = {
    val number = Versions.next(ctx, mid, MODEL_VERSION.MID, MODEL_VERSION.VNO)
    val manifest = publish(modelFolders, mid, number)
    val row = ctx.newRecord(MODEL_VERSION)
    row.setMid(mid)
    row.setVno(number)
    row.setCreatorUid(creatorUid)
    row.setName(Option(name).getOrElse(s"v$number"))
    row.setVersionHash(manifest.digest)
    row.setFileCount(manifest.files.size)
    row.setSizeBytes(manifest.size)
    row.store()
    modelFolders.settle(mid, number)
    row.into(classOf[ModelVersion])
  }
}
