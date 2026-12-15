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
import org.apache.texera.dao.SqlServer
import org.apache.texera.dao.SqlServer.withTransaction
import org.apache.texera.dao.jooq.generated.tables.DatasetVersion.DATASET_VERSION
import org.apache.texera.dao.jooq.generated.tables.ModelVersion.MODEL_VERSION
import org.apache.texera.resource.AccessLevel

import java.net.{URI, URLEncoder}
import java.nio.charset.StandardCharsets
import java.nio.file.{InvalidPathException, Paths}
import scala.jdk.CollectionConverters.IteratorHasAsScala

/**
  * A file of one version of a dataset or of a model, by what its place in the file space is
  * named with (design/file-space.md): `<kind>/<id>/<version>/<path>`.
  *
  * @param id      the resource's id
  * @param version the version's number within the resource
  * @param path    the file's path within the version, its names joined by `/`
  */
case class VersionedFile(resourceType: ResourceType.Value, id: Int, version: Int, path: String)

/**
  * Resolves versioned-resource (dataset / model) logical paths to physical URIs.
  */
object FileResolver {

  // A version as its tables name it: the resource and its repository, the version's number
  // and its hash.
  private case class Version(id: Int, repositoryName: String, number: Int, hash: String)

  val DATASET_FILE_URI_SCHEME = "dataset"
  val MODEL_FILE_URI_SCHEME = "model"

  /**
    * Builds a [[ScanFileResolver]] scoped to `uid`.
    */
  def forUser(uid: Integer): ScanFileResolver = fileName => resolveForUser(fileName, uid)

  /** A [[RepositoryVersionResolver]] that pins only the versions `uid` may read. */
  def repositoryVersionResolverForUser(uid: Integer): RepositoryVersionResolver =
    versionPath => resolveRepositoryVersion(versionPath, uid)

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
    * @throws org.apache.commons.vfs2.FileNotFoundException if the path does not resolve
    */
  def resolveVersionedFile(fileName: String, reader: Option[Integer]): VersionedFile =
    try {
      if (isFileResolved(fileName)) throw new FileNotFoundException(fileName)
      val (resourceType, ownerEmail, resourceName, versionName, file) =
        parsePrefixedPath(fileName)
          .filter { case (_, _, _, _, file) => file.nonEmpty }
          .getOrElse(throw new FileNotFoundException(fileName))
      val version = lookup(resourceType, ownerEmail, resourceName, versionName, fileName, reader)
      VersionedFile(resourceType, version.id, version.number, file.mkString("/"))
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

  /**
    * A name that resolves to nothing is a [[FileNotFoundException]] of that name: one already
    * resolved, one that is no versioned-resource path, or one of a resource or version that does
    * not exist or that `reader` may not read. Whatever else fails is the lookup's own failure
    * and is thrown as it is, so that a database that cannot answer is never taken for a file
    * that is not there.
    */
  private def resolveLogicalPath(fileName: String, reader: Option[Integer]): URI = {
    if (isFileResolved(fileName)) {
      throw new FileNotFoundException(fileName)
    }
    try versionedResourceResolveFunc(fileName, reader)
    catch {
      case e: Throwable =>
        unwrapNotFound(e) match {
          case _: FileNotFoundException | _: InvalidPathException =>
            throw new FileNotFoundException(fileName)
          case lookupFailure => throw lookupFailure
        }
    }
  }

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
    * Resolves a versioned-resource logical path to its physical `scheme:///` URI.
    *
    * The leading prefix selects the resource kind; only the per-type DB lookup and URI scheme
    * differ, so adding a new versioned resource is a single new `case` below plus a lookup helper.
    * An unprefixed path is resolved as a legacy dataset path (see [[parsePrefixedPath]]).
    *
    * Input:  /<prefix>/ownerEmail/resourceName/versionName/fileRelativePath (or legacy unprefixed)
    * Output: {scheme}:///{repositoryName}/{versionHash}/fileRelativePath
    *   e.g. /dataset/bob@x.com/twitter/v1/dir/f.csv -> dataset:///dataset-15/adeq233td/dir/f.csv
    *        /model/bob@x.com/resnet/v1/weights/m.pt -> model:///model-15/adeq233td/weights/m.pt
    *
    * @throws java.io.FileNotFoundException if the path is not a valid versioned-resource path, the
    *                                       resource/version does not exist, or the URI is malformed
    */
  private def versionedResourceResolveFunc(fileName: String, reader: Option[Integer]): URI = {
    val (resourceType, ownerEmail, resourceName, versionName, fileRelativePathSegments) =
      parsePrefixedPath(fileName)
        .filter { case (_, _, _, _, file) => file.nonEmpty }
        .getOrElse(
          throw new FileNotFoundException(s"Versioned-resource file $fileName not found.")
        )

    val scheme = resourceType match {
      case ResourceType.Dataset => DATASET_FILE_URI_SCHEME
      case ResourceType.Model   => MODEL_FILE_URI_SCHEME
      case other =>
        throw new FileNotFoundException(s"Unsupported resource type $other for file $fileName.")
    }
    val version = lookup(resourceType, ownerEmail, resourceName, versionName, fileName, reader)

    buildVersionedFileURI(
      scheme,
      version.repositoryName,
      version.hash,
      fileRelativePathSegments,
      fileName
    )
  }

  /**
    * Builds the physical URI {scheme}:///{repositoryName}/{versionHash}/{fileRelativePath},
    * URL-encoding each file-relative-path segment. Uses forward slash on both Linux and Windows.
    */
  private def buildVersionedFileURI(
      scheme: String,
      repositoryName: String,
      versionHash: String,
      fileRelativePathSegments: Array[String],
      fileName: String
  ): URI = {
    val fileRelativePath =
      Paths.get(fileRelativePathSegments.head, fileRelativePathSegments.tail: _*)

    val encodedFileRelativePath = fileRelativePath
      .iterator()
      .asScala
      .map(segment => URLEncoder.encode(segment.toString, StandardCharsets.UTF_8))
      .toArray

    val allPathSegments = Array(repositoryName, versionHash) ++ encodedFileRelativePath
    val encodedPath = "/" + allPathSegments.mkString("/")

    try {
      new URI(scheme, "", encodedPath, null)
    } catch {
      case _: Exception =>
        throw new FileNotFoundException(s"Versioned-resource file $fileName not found.")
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

      val datasetVersion = ctx
        .select(DATASET_VERSION.VNO, DATASET_VERSION.VERSION_HASH)
        .from(DATASET_VERSION)
        .where(DATASET_VERSION.DID.eq(dataset.did))
        .and(DATASET_VERSION.NAME.eq(versionName))
        .fetchOne()

      if (datasetVersion == null) {
        throw new FileNotFoundException(s"Dataset file $fileName not found.")
      }
      Version(dataset.did, dataset.repositoryName, datasetVersion.value1(), datasetVersion.value2())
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

      val modelVersion = ctx
        .select(MODEL_VERSION.VNO, MODEL_VERSION.VERSION_HASH)
        .from(MODEL_VERSION)
        .where(MODEL_VERSION.MID.eq(model.mid))
        .and(MODEL_VERSION.NAME.eq(versionName))
        .fetchOne()

      if (modelVersion == null) {
        throw new FileNotFoundException(s"Model file $fileName not found.")
      }
      Version(model.mid, model.repositoryName, modelVersion.value1(), modelVersion.value2())
    }

  /**
    * Resolves a version path to the repository and commit backing it — the pair that addresses
    * a mount, a mount being a whole repository pinned to one commit — on behalf of `reader`.
    *
    * This is the only check made for `reader`. The mount authority checks read access too, but
    * for the user whose token the computing unit presents — the one who created the unit — not
    * for `reader`; so when the two differ, a run needs both to be able to read the version.
    *
    * @throws org.apache.commons.vfs2.FileNotFoundException if the path names no version, or one
    *                                                       `reader` cannot read
    */
  def resolveRepositoryVersion(versionPath: String, reader: Integer): (String, String) = {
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
      (version.repositoryName, version.hash)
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
