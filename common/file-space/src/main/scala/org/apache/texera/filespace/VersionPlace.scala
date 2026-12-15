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

import java.nio.file.{Files, NoSuchFileException, Path}
import scala.util.Try

/**
  * Where one version of a dataset or of a model is, in a file space or in the folder a
  * computing unit mounts, which is laid out the same way: `datasets/7/3`.
  *
  * @param kind    `datasets` or `models`
  * @param id      the id of the dataset or of the model
  * @param version the version's number among those of its dataset or model: 1, 2, 3...
  * @throws IllegalArgumentException if the kind is neither, or a number is below 1
  */
final case class VersionPlace(kind: String, id: Int, version: Int) {
  if (!VersionPlace.Kinds.contains(kind))
    throw new IllegalArgumentException(
      s"A version is of ${VersionPlace.Kinds.toSeq.sorted.mkString(" or of ")}: not of '$kind'."
    )
  if (id < 1 || version < 1)
    throw new IllegalArgumentException(
      s"A version's place has its resource's id and its own number, both from 1: not $id and $version."
    )

  /** The version's folder under `root`: a file space's root, or the folder a unit mounts. */
  def in(root: Path): Path = root.resolve(kind).resolve(id.toString).resolve(version.toString)

  /**
    * A file of the version under `root`, by its path in the version.
    *
    * @throws IllegalArgumentException if `path` is not a path in the version
    */
  def file(root: Path, path: String): Path = VersionPlace.under(in(root), path)

  /**
    * The version's manifest under `root`, a file space's root: beside the version's folder, so
    * that the folder holds the version's files and nothing else.
    */
  def manifestIn(root: Path): Path = in(root).resolveSibling(s"$version.json")

  /**
    * What the version holds, as its manifest under `root` says: None for a version that was not
    * published. Whoever has the space mounted can ask, also a service that only reads it.
    *
    * @throws java.io.IOException if what is there is not a manifest
    */
  def manifest(root: Path): Option[VersionManifest] =
    try Some(VersionManifest.parse(Files.readAllBytes(manifestIn(root))))
    catch { case _: NoSuchFileException => None }

  /**
    * The place of the version's file at `path`, as a path in the space:
    * `datasets/7/3/raw/visits.csv`. It names the file wherever the space's layout is kept: in
    * the space, and in the folder a computing unit mounts.
    *
    * @throws IllegalArgumentException if `path` is not a path in the version
    */
  def placeOf(path: String): String = s"$this/${VersionPlace.names(path).mkString("/")}"

  /** The place as a path in the space: `datasets/7/3`. */
  override def toString: String = s"$kind/$id/$version"
}

object VersionPlace {

  /** What has versions in the file space. */
  val Kinds: Set[String] = Set(FileSpace.Datasets, FileSpace.Models)

  /** The place a path in the space names, such as `models/12/4`: None when it names none. */
  def parse(place: String): Option[VersionPlace] =
    Option(place).map(_.split("/", -1)).collect {
      case Array(kind, id, version) if Kinds.contains(kind) && number(id) && number(version) =>
        VersionPlace(kind, id.toInt, version.toInt)
    }

  /**
    * The version and the path in it that the place of a file names, such as
    * `datasets/7/3/raw/visits.csv` ([[VersionPlace.placeOf]]): None when it names no file of a
    * version.
    */
  def fileAt(place: String): Option[(VersionPlace, String)] =
    Option(place)
      .map(_.split("/", 4))
      .collect { case Array(kind, id, version, path) => (parse(s"$kind/$id/$version"), path) }
      .collect { case (Some(version), path) if Try(names(path)).isSuccess => (version, path) }

  // A number from 1, written as the place writes it.
  private def number(written: String): Boolean =
    written.matches("[1-9][0-9]{0,9}") && written.toLong <= Int.MaxValue

  /**
    * The names of a path in a version, such as `raw/visits.csv`: the folders it is in, then the
    * file's own. A name is no way out of the folder it is in.
    *
    * @throws IllegalArgumentException if `path` is not such a path
    */
  def names(path: String): Seq[String] = {
    val names = Option(path).map(_.split("/", -1).toSeq).getOrElse(Seq.empty)
    if (names.isEmpty || !names.forall(Folders.plain))
      throw new IllegalArgumentException(s"'$path' is not the path of a file in a version.")
    names
  }

  /**
    * The file at `path` under `folder`.
    *
    * @throws IllegalArgumentException if `path` is not the path of a file in a version
    */
  def under(folder: Path, path: String): Path = names(path).foldLeft(folder)(_.resolve(_))
}
