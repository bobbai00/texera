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
import org.apache.texera.filespace.VersionPlace

import java.nio.file.{Path, Paths}

object FileSpaceDatasetVersionLister {

  /**
    * The lister of the dataset versions user `uid` may read, over the file space at `root`:
    * where this service has it mounted, unless another is given.
    */
  def forUser(
      uid: Integer,
      root: Path = Paths.get(FileSpaceConfig.root)
  ): FileSpaceDatasetVersionLister =
    new FileSpaceDatasetVersionLister(root, FileResolver.resolveVersion(_, uid))

  /**
    * The path of the dataset version `versionPath` names, as every file of the version is named
    * under it: /dataset/ownerEmail/datasetName/versionName. A path may leave the /dataset prefix
    * out, as some stored paths do, and whatever follows the version is dropped.
    *
    * @throws FileNotFoundException if the path stops short of a version, or is the path of
    *                               another kind of resource
    */
  private[storage] def canonicalVersionPath(versionPath: String): String = {
    val segments = Option(versionPath).getOrElse("").split("/").filter(_.nonEmpty)
    val ownerDatasetVersion = segments.headOption.flatMap(ResourceType.fromPrefix) match {
      case Some(ResourceType.Dataset) => segments.slice(1, 4)
      case Some(_)                    => Array.empty[String]
      case None                       => segments.take(3)
    }
    if (ownerDatasetVersion.length < 3) {
      throw new FileNotFoundException(
        s"Invalid dataset version path '$versionPath'; expected " +
          s"/${ResourceType.Dataset}/ownerEmail/datasetName/versionName"
      )
    }
    s"/${ResourceType.Dataset}/${ownerDatasetVersion.mkString("/")}"
  }
}

/**
  * Lists the versions of datasets, which are folders of the file space: a version's files are
  * those its manifest names, each at its place. It reads the space, and writes nothing.
  *
  * @param root     the file space's root, as this service has it mounted
  * @param versions says which version a version path names, for the user the listings are made
  *                 for: a version that user may not read is not listed
  */
class FileSpaceDatasetVersionLister(root: Path, versions: String => VersionPlace)
    extends DatasetVersionLister {

  /**
    * @throws IllegalStateException if the version has no manifest under `root`: its row was
    *                               found, so the file space is not what is mounted there
    */
  override def list(versionPath: String, atMost: Int): Seq[ListedFile] = {
    val canonicalPath = FileSpaceDatasetVersionLister.canonicalVersionPath(versionPath)
    val version = versions(canonicalPath)
    val manifest = version
      .manifest(root)
      .getOrElse(
        throw new IllegalStateException(
          s"$version has no manifest in the file space at $root: is the file space mounted there?"
        )
      )
    // A manifest keeps its files by path.
    manifest.files
      .take(atMost)
      .map(file => ListedFile(s"$canonicalPath/${file.path}", version.placeOf(file.path)))
  }
}
