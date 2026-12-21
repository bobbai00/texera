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
import org.apache.texera.amber.core.executor.InputVersion
import org.apache.texera.dao.SqlServer
import org.apache.texera.dao.SqlServer.withTransaction
import org.apache.texera.dao.jooq.generated.enums.ResourceKindEnum
import org.apache.texera.dao.jooq.generated.tables.DatasetVersion.DATASET_VERSION
import org.apache.texera.dao.jooq.generated.tables.ModelVersion.MODEL_VERSION
import org.apache.texera.dao.jooq.generated.tables.Resource.RESOURCE
import org.apache.texera.dao.jooq.generated.tables.User.USER
import org.apache.texera.filespace.{FileSpace, VersionPlace}
import org.apache.texera.resource.AccessLevel

import java.net.{URI, URLDecoder, URLEncoder}
import java.nio.charset.StandardCharsets.UTF_8
import java.nio.file.{InvalidPathException, Path, Paths}
import scala.util.Try

/**
  * A file of one version of a dataset or of a model, by what its place in the file space is
  * named with (design/file-space.md): `<kind>/<id>/<version>/<path>`.
  *
  * @param id      the resource's id
  * @param version the version's number within the resource
  * @param path    the file's path within the version, its names joined by `/`
  */
case class VersionedFile(resourceType: ResourceType.Value, id: Int, version: Int, path: String) {

  /**
    * The version the file is of, by its place in the file space: `datasets/7/3`.
    *
    * @throws IllegalArgumentException if the id or the version is below 1
    */
  def versionPlace: VersionPlace = VersionedFile.placeOf(resourceType, id, version)

  /**
    * The file's place in the file space: `datasets/7/3/raw/visits.csv`.
    *
    * @throws IllegalArgumentException if `path` is not a path in a version, as one with a name
    *                                  of `..` is not
    */
  def place: String = versionPlace.placeOf(path)

  /** The file itself under `root`: a file space's root, or the folder a unit mounts. */
  def in(root: Path): Path = versionPlace.file(root, path)

  /**
    * The URI a file's name resolves to: `dataset:///7/3/raw/visits.csv`, each name of the
    * file's path encoded as in a form. [[VersionedFile.of]] reads it back.
    *
    * @throws IllegalArgumentException as [[place]] does
    */
  def uri: URI = {
    val names = VersionPlace.names(path).map(URLEncoder.encode(_, UTF_8))
    val of = versionPlace
    new URI(resourceType.toString, "", s"/${of.id}/${of.version}/${names.mkString("/")}", null)
  }
}

object VersionedFile {

  // What the file space names the versions of each kind of resource under.
  private val Kinds: Map[ResourceType.Value, String] =
    Map(ResourceType.Dataset -> FileSpace.Datasets, ResourceType.Model -> FileSpace.Models)

  /** The place in the file space of version `version` of the dataset or model `id`. */
  def placeOf(resourceType: ResourceType.Value, id: Int, version: Int): VersionPlace =
    VersionPlace(Kinds(resourceType), id, version)

  /**
    * The file `uri` names: a URI that a file's name was resolved to ([[VersionedFile.uri]]).
    *
    * @throws IllegalArgumentException if `uri` is no such URI
    */
  def of(uri: URI): VersionedFile = {
    val named = for {
      resourceType <- Option(uri.getScheme).flatMap(ResourceType.fromPrefix)
      if Option(uri.getAuthority).forall(_.isEmpty) && uri.getQuery == null &&
        uri.getFragment == null
      // "/7/3/raw/visits.csv": nothing, the id, the version, then the file's names.
      names = Option(uri.getPath).getOrElse("").split("/", -1).toSeq
      if names.length >= 4 && names.head.isEmpty
      version <- VersionPlace.parse(s"${Kinds(resourceType)}/${names(1)}/${names(2)}")
      decoded <- Try(names.drop(3).map(URLDecoder.decode(_, UTF_8))).toOption
      // Each is one name of the file's path, as it was before it was encoded.
      if Try(VersionPlace.names(decoded.mkString("/"))).toOption.contains(decoded)
    } yield VersionedFile(resourceType, version.id, version.version, decoded.mkString("/"))
    named.getOrElse(
      throw new IllegalArgumentException(
        s"'$uri' is not the URI of a file of a dataset or of a model: " +
          s"<${ResourceType.values.mkString("|")}>:///<id>/<version>/<file>."
      )
    )
  }
}

/**
  * Resolves versioned-resource (dataset / model) logical paths to the files they name: a file
  * of one version, by the resource's id and the version's number (design/file-space.md).
  */
object FileResolver {

  // A version as its tables name it: the resource's id and the version's number.
  private case class Version(id: Int, number: Int)

  val DATASET_FILE_URI_SCHEME = "dataset"
  val MODEL_FILE_URI_SCHEME = "model"

  /**
    * Builds a [[ScanFileResolver]] scoped to `uid`.
    */
  def forUser(uid: Integer): ScanFileResolver = fileName => resolveForUser(fileName, uid)

  /** Builds a [[VersionPathResolver]] scoped to `uid`: it finds the versions `uid` may read. */
  def versionPathsFor(uid: Integer): VersionPathResolver =
    (rid, vno) => versionPathOf(rid, vno, uid)

  /**
    * The path operators name version `vno` of the dataset or model `rid` by, for `reader`: the
    * inverse of what [[resolveVersion]] reads. None where `rid` is no dataset or model, where it
    * has no version `vno`, or where `reader` may not read it.
    */
  def versionPathOf(rid: Int, vno: Int, reader: Integer): Option[String] =
    withTransaction(SqlServer.getInstance().createDSLContext()) { ctx =>
      Option(
        ctx
          .select(RESOURCE.KIND, RESOURCE.NAME, USER.EMAIL)
          .from(RESOURCE)
          .join(USER)
          .on(USER.UID.eq(RESOURCE.OWNER_UID))
          .where(RESOURCE.RID.eq(rid))
          .fetchOne()
      ).flatMap { resource =>
        val versionName = resource.get(RESOURCE.KIND) match {
          case ResourceKindEnum.DATASET if Datasets.levelOf(ctx, rid, reader) >= AccessLevel.Read =>
            Option(
              ctx
                .select(DATASET_VERSION.NAME)
                .from(DATASET_VERSION)
                .where(DATASET_VERSION.DID.eq(rid))
                .and(DATASET_VERSION.VNO.eq(vno))
                .fetchOne(DATASET_VERSION.NAME)
            ).map(ResourceType.Dataset -> _)
          case ResourceKindEnum.MODEL if Models.levelOf(ctx, rid, reader) >= AccessLevel.Read =>
            Option(
              ctx
                .select(MODEL_VERSION.NAME)
                .from(MODEL_VERSION)
                .where(MODEL_VERSION.MID.eq(rid))
                .and(MODEL_VERSION.VNO.eq(vno))
                .fetchOne(MODEL_VERSION.NAME)
            ).map(ResourceType.Model -> _)
          case _ => None
        }
        versionName.map {
          case (resourceType, name) =>
            s"/$resourceType/${resource.get(USER.EMAIL)}/${resource.get(RESOURCE.NAME)}/$name"
        }
      }
    }

  /**
    * Resolves a versioned-resource logical path on behalf of `uid`.
    *
    * @throws org.apache.commons.vfs2.FileNotFoundException if the path does not resolve for `uid`
    */
  def resolveForUser(fileName: String, uid: Integer): URI =
    resolveLogicalPath(fileName, reader = Some(uid))

  /**
    * Resolves a versioned-resource logical path without a user scope.
    *
    * @throws org.apache.commons.vfs2.FileNotFoundException if the path does not resolve
    */
  def resolveVersionedResource(fileName: String): URI =
    resolveLogicalPath(fileName, reader = None)

  /**
    * Resolves a versioned-resource logical path to the file it names, for `reader` when one
    * is given: the same paths as [[resolveForUser]], and the same answer for one that names
    * nothing.
    *
    * A name that resolves to nothing is a [[FileNotFoundException]] of that name: one already
    * resolved, one that is no versioned-resource path, one whose path in the version has a name
    * like `..`, which no version has a file at, or one of a resource or version that does not
    * exist or that `reader` may not read. Whatever else fails is the lookup's own failure and
    * is thrown as it is, so that a database that cannot answer is never taken for a file that
    * is not there.
    *
    * @throws org.apache.commons.vfs2.FileNotFoundException if the path does not resolve
    */
  def resolveVersionedFile(fileName: String, reader: Option[Integer]): VersionedFile =
    try {
      if (isFileResolved(fileName)) throw new FileNotFoundException(fileName)
      val (resourceType, ownerEmail, resourceName, versionName, file) =
        parsePrefixedPath(fileName)
          .filter { case (_, _, _, _, file) => file.nonEmpty }
          .getOrElse(throw new FileNotFoundException(fileName))
      val path = file.mkString("/")
      if (Try(VersionPlace.names(path)).isFailure) throw new FileNotFoundException(fileName)
      val version = lookup(resourceType, ownerEmail, resourceName, versionName, fileName, reader)
      VersionedFile(resourceType, version.id, version.number, path)
    } catch {
      case e: Throwable =>
        unwrapNotFound(e) match {
          case _: FileNotFoundException | _: InvalidPathException =>
            throw new FileNotFoundException(fileName)
          case lookupFailure => throw lookupFailure
        }
    }

  private def lookup(
      resourceType: ResourceType.Value,
      ownerEmail: String,
      resourceName: String,
      versionName: String,
      fileName: String,
      reader: Option[Integer]
  ): Version =
    resourceType match {
      case ResourceType.Dataset =>
        lookupDataset(ownerEmail, resourceName, versionName, fileName, reader)
      case ResourceType.Model =>
        lookupModel(ownerEmail, resourceName, versionName, fileName, reader)
      case other =>
        throw new FileNotFoundException(s"Unsupported resource type $other for file $fileName.")
    }

  // The URI of the file a name resolves to ([[VersionedFile.uri]]).
  private def resolveLogicalPath(fileName: String, reader: Option[Integer]): URI =
    resolveVersionedFile(fileName, reader).uri

  /**
    * Parses a versioned-resource file path into its components, or None if it is not well-formed.
    *
    * Two accepted forms:
    *   - Prefixed:  /<prefix>/ownerEmail/resourceName/versionName/fileRelativePath (>= 5 segments)
    *     where the leading segment names a known [[ResourceType]] (dataset, model, …), so a single
    *     caller can dispatch to the right backing table.
    *   - Legacy unprefixed (datasets only, backward compat): /ownerEmail/datasetName/versionName/
    *     fileRelativePath (>= 4 segments), resolved as a dataset. Models are new and always require
    *     the /model/ prefix.
    *
    * @param fileName the file path to parse
    * @return Some((resourceType, ownerEmail, resourceName, versionName, fileRelativePath)) if valid,
    *         None otherwise
    */
  private def parsePrefixedPath(
      fileName: String
  ): Option[(ResourceType.Value, String, String, String, Array[String])] = {
    if (Option(fileName).forall(_.trim.isEmpty)) return None
    val filePath = Paths.get(fileName.trim)
    val pathSegments = (0 until filePath.getNameCount).map(filePath.getName(_).toString).toArray

    pathSegments.headOption.flatMap(ResourceType.fromPrefix) match {
      case Some(resourceType) =>
        // Prefixed: /<prefix>/ownerEmail/resourceName/versionName, then the file path if any.
        if (pathSegments.length < 4) None
        else
          Some(
            (resourceType, pathSegments(1), pathSegments(2), pathSegments(3), pathSegments.drop(4))
          )
      case None =>
        // Legacy unprefixed dataset path (backward compat): /ownerEmail/datasetName/versionName.
        // TODO(dataset-prefix): require the prefix once all stored paths are migrated (36.sql).
        if (pathSegments.length >= 3)
          Some(
            (
              ResourceType.Dataset,
              pathSegments(0),
              pathSegments(1),
              pathSegments(2),
              pathSegments.drop(3)
            )
          )
        else None
    }
  }

  /**
    * Looks up a dataset + version by owner email / name / version name.
    *
    * @param reader if given, the user who must be able to read the dataset
    * @throws java.io.FileNotFoundException if the dataset or version does not exist, or the
    *                                       reader cannot read the dataset
    */
  private def lookupDataset(
      ownerEmail: String,
      datasetName: String,
      versionName: String,
      fileName: String,
      reader: Option[Integer]
  ): Version =
    withTransaction(
      SqlServer
        .getInstance()
        .createDSLContext()
    ) { ctx =>
      // By the one access rule, which reads a dataset made in a conversation to whoever the
      // conversation is shared with.
      val dataset = Datasets
        .find(ctx, ownerEmail, datasetName)
        .filter(found =>
          reader.forall(uid => Datasets.levelOf(ctx, found.did, uid) >= AccessLevel.Read)
        )
        .getOrElse(throw new FileNotFoundException(s"Dataset file $fileName not found."))

      val number = ctx
        .select(DATASET_VERSION.VNO)
        .from(DATASET_VERSION)
        .where(DATASET_VERSION.DID.eq(dataset.did))
        .and(DATASET_VERSION.NAME.eq(versionName))
        .fetchOne(DATASET_VERSION.VNO)

      if (number == null) {
        throw new FileNotFoundException(s"Dataset file $fileName not found.")
      }
      Version(dataset.did, number)
    }

  /**
    * Looks up a model + version by owner email / name / version name. Mirrors
    * [[lookupDataset]] against the model tables.
    *
    * @param reader if given, the user who must be able to read the model
    * @throws java.io.FileNotFoundException if the model or version does not exist, or the
    *                                       reader cannot read the model
    */
  private def lookupModel(
      ownerEmail: String,
      modelName: String,
      versionName: String,
      fileName: String,
      reader: Option[Integer]
  ): Version =
    withTransaction(
      SqlServer
        .getInstance()
        .createDSLContext()
    ) { ctx =>
      val model = Models
        .find(ctx, ownerEmail, modelName)
        .filter(found =>
          reader.forall(uid => Models.levelOf(ctx, found.mid, uid) >= AccessLevel.Read)
        )
        .getOrElse(throw new FileNotFoundException(s"Model file $fileName not found."))

      val number = ctx
        .select(MODEL_VERSION.VNO)
        .from(MODEL_VERSION)
        .where(MODEL_VERSION.MID.eq(model.mid))
        .and(MODEL_VERSION.NAME.eq(versionName))
        .fetchOne(MODEL_VERSION.VNO)

      if (number == null) {
        throw new FileNotFoundException(s"Model file $fileName not found.")
      }
      Version(model.mid, number)
    }

  /**
    * Resolves a version path to the version it names, by its place in the file space
    * (`datasets/7/3`), on behalf of `reader`: the only check made for `reader`.
    *
    * @throws org.apache.commons.vfs2.FileNotFoundException if the path names no version, or one
    *                                                       `reader` cannot read
    */
  def resolveVersion(versionPath: String, reader: Integer): VersionPlace =
    lookupVersion(versionPath, reader)._2

  /**
    * Resolves a version path to the version as the code of an operator reads it, a folder, on
    * behalf of `reader`: under the path every path of its files starts with, its kind in front
    * (`/dataset/ownerEmail/datasetName/versionName`), with its place in the file space
    * (`datasets/7/3`).
    *
    * @throws org.apache.commons.vfs2.FileNotFoundException if the path names no version, or one
    *                                                       `reader` cannot read
    */
  def resolveInputVersion(versionPath: String, reader: Integer): InputVersion = {
    val (name, place) = lookupVersion(versionPath, reader)
    InputVersion(name, place.toString)
  }

  // The version `versionPath` names, as `reader` may read it: its path with its kind in front,
  // and its place.
  private def lookupVersion(versionPath: String, reader: Integer): (String, VersionPlace) = {
    // Nothing may follow the version: a longer path names a file, a different request.
    val (resourceType, ownerEmail, resourceName, versionName) =
      parsePrefixedPath(versionPath) match {
        case Some((resourceType, ownerEmail, resourceName, versionName, file)) if file.isEmpty =>
          (resourceType, ownerEmail, resourceName, versionName)
        case _ =>
          throw new FileNotFoundException(
            s"Versioned-resource version path '$versionPath' is invalid; expected " +
              s"/<${ResourceType.values.mkString("|")}>/ownerEmail/resourceName/versionName."
          )
      }

    try {
      val version =
        lookup(resourceType, ownerEmail, resourceName, versionName, versionPath, Some(reader))
      s"/$resourceType/$ownerEmail/$resourceName/$versionName" ->
        VersionedFile.placeOf(resourceType, version.id, version.number)
    } catch {
      case e: Throwable => throw unwrapNotFound(e)
    }
  }

  // withTransaction rethrows whatever the block threw wrapped in a DataAccessException, which
  // would reach the caller as an opaque database error instead of "no such version".
  private def unwrapNotFound(e: Throwable): Throwable =
    Iterator
      .iterate(e)(_.getCause)
      .takeWhile(_ != null)
      .collectFirst { case notFound: FileNotFoundException => notFound }
      .getOrElse(e)

  /**
    * Checks if a given file path has a valid scheme.
    *
    * A one-letter scheme is a Windows drive letter (`C:/data/a.csv`), not a URI scheme.
    *
    * @param filePath The file path to check.
    * @return `true` if the file path contains a valid scheme, `false` otherwise.
    */
  def isFileResolved(filePath: String): Boolean = {
    try {
      val uri = new URI(filePath)
      uri.getScheme != null && uri.getScheme.length > 1
    } catch {
      case _: Exception => false // Invalid URI format
    }
  }

  /**
    * Extracts the owner email and dataset name from a dataset logical path,
    * or None if it is not a well-formed dataset path.
    */
  def parseDatasetOwnerAndName(path: String): Option[(String, String)] = {
    if (path == null) {
      return None
    }
    parsePrefixedPath(path).collect {
      case (ResourceType.Dataset, ownerEmail, datasetName, _, file) if file.nonEmpty =>
        (ownerEmail, datasetName)
    }
  }
}
