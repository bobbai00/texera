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

package org.apache.texera.service.resource

import com.typesafe.scalalogging.LazyLogging
import io.dropwizard.auth.Auth
import jakarta.annotation.security.{PermitAll, RolesAllowed}
import jakarta.ws.rs._
import jakarta.ws.rs.core._
import org.apache.texera.common.config.StorageConfig
import org.apache.texera.common.util.EmailUtil
import org.apache.texera.amber.core.storage.util.LakeFSStorageClient
import org.apache.texera.amber.core.storage.{DatasetEntry, Datasets, ResourceType}
import org.apache.texera.auth.SessionUser
import org.apache.texera.dao.SqlServer
import org.apache.texera.dao.SqlServer.withTransaction
import org.apache.texera.dao.jooq.generated.enums.UserRoleEnum
import org.apache.texera.dao.jooq.generated.tables.Dataset.DATASET
import org.apache.texera.dao.jooq.generated.tables.DatasetContributor.DATASET_CONTRIBUTOR
import org.apache.texera.dao.jooq.generated.tables.DatasetVersion.DATASET_VERSION
import org.apache.texera.dao.jooq.generated.tables.User.USER
import org.apache.texera.dao.jooq.generated.tables.pojos.DatasetVersion
import org.apache.texera.resource.{AccessLevel, Resources, Versions}
import org.apache.texera.service.`type`.{Diff, ExistingUploadFilesRequest, LakeFSFileNode}
import org.apache.texera.service.resource.DatasetResource.{context, _}
import org.apache.texera.service.util.CoverImageUtils
import org.apache.texera.service.util.CoverImageUtils.CoverImageRequest
import org.apache.texera.service.util.S3StorageClient
import org.jooq.impl.DSL
import org.jooq.{DSLContext, EnumType}

import java.io.InputStream
import java.net.URI
import java.util
import java.util.Optional
import scala.jdk.CollectionConverters._
import scala.jdk.OptionConverters._
import org.apache.texera.service.util.LakeFSExceptionHandler.withLakeFSErrorHandling

object DatasetResource {

  private def context =
    SqlServer
      .getInstance()
      .createDSLContext()

  /**
    * Helper function to get the dataset from DB using did. An id of another kind of resource
    * names no dataset.
    */
  private def getDatasetByID(ctx: DSLContext, did: Integer): DatasetEntry =
    Datasets.find(ctx, did).getOrElse(throw new NotFoundException(f"Dataset $did not found"))

  /** Scoped to `did`: the access check runs against `did`, so an unscoped lookup would
    * resolve another dataset's version through this repository.
    */
  private def getDatasetVersionByID(
      ctx: DSLContext,
      did: Integer,
      dvid: Integer
  ): DatasetVersion = {
    val version = ctx
      .selectFrom(DATASET_VERSION)
      .where(DATASET_VERSION.DVID.eq(dvid).and(DATASET_VERSION.DID.eq(did)))
      .fetchOneInto(classOf[DatasetVersion])
    if (version == null) {
      throw new NotFoundException("Dataset Version not found")
    }
    version
  }

  /**
    * Helper function to get the latest dataset version from the DB
    */
  private def getLatestDatasetVersion(
      ctx: DSLContext,
      did: Integer
  ): Option[DatasetVersion] = {
    ctx
      .selectFrom(DATASET_VERSION)
      .where(DATASET_VERSION.DID.eq(did))
      .orderBy(DATASET_VERSION.CREATION_TIME.desc())
      .limit(1)
      .fetchOptionalInto(classOf[DatasetVersion])
      .toScala
  }

  /**
    * Helper function to get the contributors using the did
    */
  def getContributorsByDid(ctx: DSLContext, did: Integer): List[Contributor] = {
    ctx
      .selectFrom(DATASET_CONTRIBUTOR)
      .where(DATASET_CONTRIBUTOR.DID.eq(did))
      .fetch()
      .asScala
      .toList
      .map { record =>
        Contributor(
          name = record.getName,
          creator = record.getCreator,
          affiliation = record.getAffiliation,
          email = record.getEmail,
          comments = record.getComments,
          uid = Option(record.getUid)
        )
      }
  }

  /**
    * Resolves a normalized contributor email to a user account, creating a
    * placeholder account when no user with that email exists.
    */
  private def resolveContributorUid(
      ctx: DSLContext,
      did: Integer,
      name: String,
      normalizedEmail: String
  ): Integer = {
    val existing = ctx
      .select(USER.UID)
      .from(USER)
      .where(DSL.lower(USER.EMAIL).eq(normalizedEmail))
      .fetchOne(USER.UID)
    if (existing != null) {
      existing
    } else {
      val placeholder = ctx.newRecord(USER)
      placeholder.setName(name)
      placeholder.setEmail(normalizedEmail)
      placeholder.setRole(UserRoleEnum.INACTIVE)
      placeholder.setIsPlaceholder(true)
      placeholder.setComment(s"Auto-created as contributor of dataset $did")
      placeholder.store()
      placeholder.getUid
    }
  }

  /**
    * Helper function to insert the contributors of a dataset in one batch
    */
  private def contributorEmail(contributor: Contributor): Option[String] =
    Option(contributor.email).map(EmailUtil.normalize).filter(_.nonEmpty)

  def validateContributors(contributors: List[Contributor]): Unit = {
    contributors.foreach { contributor =>
      if (contributor == null || contributor.name == null || contributor.name.trim.isEmpty) {
        throw new BadRequestException("Each contributor must have a name")
      }
      if (
        contributor.name.length > 256 ||
        Option(contributor.email).exists(_.length > 256) ||
        Option(contributor.affiliation).exists(_.length > 256)
      ) {
        throw new BadRequestException("Contributor fields must not exceed 256 characters")
      }
      contributorEmail(contributor).foreach { email =>
        if (!EmailUtil.isValid(email)) {
          throw new BadRequestException(s"Invalid contributor email: ${contributor.email}")
        }
      }
    }

    val emails = contributors.flatMap(contributorEmail)
    if (emails.distinct.size != emails.size) {
      throw new BadRequestException("Each contributor of a dataset must have a distinct email")
    }
  }

  def insertContributors(ctx: DSLContext, did: Integer, contributors: List[Contributor]): Unit = {
    validateContributors(contributors)
    val records = contributors.map { contributor =>
      val record = ctx.newRecord(DATASET_CONTRIBUTOR)
      record.setDid(did)
      record.setName(contributor.name)
      record.setCreator(contributor.creator)
      record.setAffiliation(contributor.affiliation)
      record.setEmail(contributor.email)
      record.setComments(contributor.comments)
      contributorEmail(contributor).foreach(email =>
        record.setUid(resolveContributorUid(ctx, did, contributor.name, email))
      )
      record
    }
    ctx.batchInsert(records.asJava).execute()
  }

  case class Contributor(
      name: String,
      creator: Boolean = false,
      affiliation: String = null,
      email: String = null,
      comments: String = null,
      uid: Option[Integer] = None
  )

  case class DatasetContributorsModification(
      did: Integer,
      contributors: Option[List[Contributor]] = None
  )

  /**
    * @param accessPrivilege what the user may do with the dataset, in the words of an access
    *                        list: WRITE for whoever may change it, its owner among them
    */
  case class DashboardDataset(
      dataset: DatasetEntry,
      ownerEmail: String,
      accessPrivilege: EnumType,
      isOwner: Boolean,
      size: Long,
      contributors: List[Contributor] = Nil
  )

  case class DashboardDatasetVersion(
      datasetVersion: DatasetVersion,
      fileNodes: List[LakeFSFileNode]
  )

  case class CreateDatasetRequest(
      datasetName: String,
      datasetDescription: String,
      isDatasetPublic: Boolean,
      isDatasetDownloadable: Boolean,
      contributors: Option[List[Contributor]] = None
  )

  val ExistingUploadFilesRequest: org.apache.texera.service.`type`.ExistingUploadFilesRequest.type =
    org.apache.texera.service.`type`.ExistingUploadFilesRequest

  case class DatasetDescriptionModification(did: Integer, description: String)

  case class DatasetNameModification(did: Integer, name: String)

  case class DatasetVersionRootFileNodesResponse(
      fileNodes: List[LakeFSFileNode],
      size: Long
  )
}

@Produces(Array(MediaType.APPLICATION_JSON, "image/jpeg", "application/pdf"))
@Path("/dataset")
class DatasetResource extends LazyLogging with ResourceUploadSupport {
  private val ERR_USER_HAS_NO_ACCESS_TO_DATASET_MESSAGE = "User has no access to this dataset"
  private val ERR_DATASET_VERSION_NOT_FOUND_MESSAGE = "The version of the dataset not found"
  private val EXPIRATION_MINUTES = 5

  // varchar(246) on DBs upgraded through sql/updates/18.sql, narrower than model's.
  private val COVER_IMAGE_MAX_PATH_LENGTH = 246

  // Matches dataset_version.name VARCHAR(128).
  private val MAX_VERSION_NAME_LENGTH = 128

  private val resourceType = ResourceType.Dataset

  override protected def resourceStorage = ResourceStorage.Dataset

  /**
    * The dataset with what the caller may do with it, when they may read it: a caller who is
    * not signed in is nobody to the access rule, and reads what is public. Shared with
    * getDashboardDataset so the cover endpoints cannot drift from it.
    */
  private def readableDataset(
      ctx: DSLContext,
      did: Integer,
      requesterUid: Option[Integer]
  ): (DatasetEntry, AccessLevel) = {
    val dataset = getDatasetByID(ctx, did)
    val level = Datasets.levelOf(ctx, did, requesterUid.orNull)
    if (level < AccessLevel.Read) {
      throw new ForbiddenException(ERR_USER_HAS_NO_ACCESS_TO_DATASET_MESSAGE)
    }
    (dataset, level)
  }

  private def requireReadAccess(
      ctx: DSLContext,
      did: Integer,
      requesterUid: Option[Integer]
  ): DatasetEntry = readableDataset(ctx, did, requesterUid)._1

  /**
    * Helper function to get the dataset from DB with additional information including user access privilege and owner email
    */
  private def getDashboardDataset(
      ctx: DSLContext,
      did: Integer,
      requesterUid: Option[Integer]
  ): DashboardDataset = {
    val (targetDataset, level) = readableDataset(ctx, did, requesterUid)

    DashboardDataset(
      targetDataset,
      Datasets.ownerEmailOf(ctx, did),
      level.privilege,
      level == AccessLevel.Own,
      withLakeFSErrorHandling(s"retrieving the size of dataset '${targetDataset.name}'") {
        LakeFSStorageClient.retrieveRepositorySize(targetDataset.repositoryName)
      },
      contributors = DatasetResource.getContributorsByDid(ctx, did)
    )
  }

  @POST
  @RolesAllowed(Array("REGULAR", "ADMIN"))
  @Path("/create")
  @Consumes(Array(MediaType.APPLICATION_JSON))
  def createDataset(
      request: CreateDatasetRequest,
      @Auth user: SessionUser,
      @HeaderParam(Resources.ConversationHeader) conversation: Integer = null,
      @HeaderParam(Resources.ProjectHeader) project: Integer = null
  ): DashboardDataset = {

    withTransaction(context) { ctx =>
      val uid = user.getUid

      val datasetName = request.datasetName

      validateDatasetName(datasetName)
      ResourceNaming.requireNameAvailable(ctx, Datasets, uid, datasetName, excludingId = None)
      // Checked before anything is created, so a bad contributor leaves no row or repository behind.
      val savedContributors = request.contributors.getOrElse(Nil)
      DatasetResource.validateContributors(savedContributors)

      // The dataset's resource row and its own row; its owner is not on its access list. A
      // conversation or a project the caller may not write in is refused here, before anything
      // is made.
      val did = failOnDuplicateDatasetName {
        Datasets.create(
          ctx,
          uid,
          datasetName,
          request.datasetDescription,
          request.isDatasetPublic,
          request.isDatasetDownloadable,
          Option(conversation),
          Option(project)
        )
      }

      // Initialize the repository in LakeFS
      val repositoryName = s"dataset-$did"
      try {
        withLakeFSErrorHandling(s"creating the repository of dataset '$datasetName'") {
          LakeFSStorageClient.initRepo(repositoryName)
        }
      } catch {
        case e: Exception =>
          // take the dataset back so a failed LakeFS init leaves no orphan row
          Datasets.delete(ctx, did)
          e match {
            case web: WebApplicationException => throw web
            case other =>
              throw new WebApplicationException(
                s"Failed to create the dataset: ${other.getMessage}"
              )
          }
      }

      LakeFSStorageClient.withRepoRollback(repositoryName) {
        // After the LakeFS call so placeholder inserts don't hold user-table locks across it.
        DatasetResource.insertContributors(ctx, did, savedContributors)

        // update repository name of the created dataset
        ctx
          .update(DATASET)
          .set(DATASET.REPOSITORY_NAME, repositoryName)
          .where(DATASET.DID.eq(did))
          .execute()

        DashboardDataset(
          getDatasetByID(ctx, did),
          user.getEmail,
          AccessLevel.Own.privilege,
          isOwner = true,
          0,
          savedContributors
        )
      }
    }
  }

  @POST
  @RolesAllowed(Array("REGULAR", "ADMIN"))
  @Path("/{did}/version/create")
  @Consumes(Array(MediaType.TEXT_PLAIN))
  def createDatasetVersion(
      versionName: String,
      @PathParam("did") did: Integer,
      @Auth user: SessionUser
  ): DashboardDatasetVersion = {
    val uid = user.getUid
    withTransaction(context) { ctx =>
      if (Datasets.levelOf(ctx, did, uid) < AccessLevel.Write) {
        throw new ForbiddenException(ERR_USER_HAS_NO_ACCESS_TO_DATASET_MESSAGE)
      }

      ResourceNaming.validateVersionDescription(versionName)

      val dataset = getDatasetByID(ctx, did)
      val datasetName = dataset.name
      val repositoryName = dataset.repositoryName

      // Check if there are any changes in LakeFS before creating a new version
      val diffs = withLakeFSErrorHandling {
        LakeFSStorageClient.retrieveUncommittedObjects(repoName = repositoryName)
      }

      if (diffs.isEmpty) {
        throw new WebApplicationException(
          "No changes detected in dataset. Version creation aborted.",
          Response.Status.BAD_REQUEST
        )
      }

      // The version's number within the dataset, which its name starts with. Taking it holds
      // the dataset's resource row until this transaction ends, so two versions made at once
      // are numbered, and committed, one after the other.
      val versionNumber = Versions.next(ctx, did, DATASET_VERSION.DID, DATASET_VERSION.VNO)

      val sanitizedVersionName = Option(versionName).filter(_.nonEmpty).getOrElse("")
      val newVersionName = if (sanitizedVersionName.isEmpty) {
        s"v$versionNumber"
      } else {
        s"v$versionNumber - $sanitizedVersionName"
      }

      // Before the commit: the commit is outside this transaction, so a name the insert
      // rejects would leave a commit no version points at and strand the staged files.
      // Code points, not String.length: VARCHAR(n) counts characters, so an emoji counts once.
      val newVersionNameLength = newVersionName.codePointCount(0, newVersionName.length)
      if (newVersionNameLength > MAX_VERSION_NAME_LENGTH) {
        throw new BadRequestException(
          s"Version name is too long: $newVersionNameLength characters, " +
            s"maximum is $MAX_VERSION_NAME_LENGTH."
        )
      }

      // Create a commit in LakeFS
      val commit = withLakeFSErrorHandling {
        LakeFSStorageClient.createCommit(
          repoName = repositoryName,
          branch = "main",
          commitMessage = s"Created dataset version: $newVersionName"
        )
      }

      if (commit == null || commit.getId == null) {
        throw new WebApplicationException(
          "Failed to create commit in LakeFS. Version creation aborted.",
          Response.Status.INTERNAL_SERVER_ERROR
        )
      }

      // Create a new dataset version entry in the database
      val datasetVersion = new DatasetVersion()
      datasetVersion.setDid(did)
      datasetVersion.setVno(versionNumber)
      datasetVersion.setCreatorUid(uid)
      datasetVersion.setName(newVersionName)
      datasetVersion.setVersionHash(commit.getId) // Store LakeFS version hash

      val insertedVersion = ctx
        .insertInto(DATASET_VERSION)
        .set(ctx.newRecord(DATASET_VERSION, datasetVersion))
        .returning()
        .fetchOne()
        .into(classOf[DatasetVersion])

      // Retrieve committed file structure
      val fileNodes = withLakeFSErrorHandling {
        LakeFSStorageClient.retrieveObjectsOfVersion(repositoryName, commit.getId)
      }

      DashboardDatasetVersion(
        insertedVersion,
        LakeFSFileNode
          .fromLakeFSRepositoryCommittedObjects(
            resourceType,
            Map((Datasets.ownerEmailOf(ctx, did), datasetName, newVersionName) -> fileNodes)
          )
      )
    }
  }

  @DELETE
  @RolesAllowed(Array("REGULAR", "ADMIN"))
  @Path("/{did}")
  def deleteDataset(@PathParam("did") did: Integer, @Auth user: SessionUser): Response = {
    val uid = user.getUid
    withTransaction(context) { ctx =>
      val dataset = getDatasetByID(ctx, did)
      if (Datasets.levelOf(ctx, dataset.did, uid) < AccessLevel.Own) {
        // throw the exception that user has no access to certain dataset
        throw new ForbiddenException(ERR_USER_HAS_NO_ACCESS_TO_DATASET_MESSAGE)
      }
      withLakeFSErrorHandling(s"deleting the repository of dataset '${dataset.name}'") {
        LakeFSStorageClient.deleteRepo(dataset.repositoryName)
      }
      // delete the directory on S3
      if (S3StorageClient.directoryExists(StorageConfig.lakefsBucketName, dataset.repositoryName)) {
        S3StorageClient.deleteDirectory(StorageConfig.lakefsBucketName, dataset.repositoryName)
      }

      // delete the dataset from the DB: its resource row, and its own row with it
      Datasets.delete(ctx, dataset.did)

      Response.ok().build()
    }
  }

  @POST
  @Consumes(Array(MediaType.APPLICATION_JSON))
  @Produces(Array(MediaType.APPLICATION_JSON))
  @RolesAllowed(Array("REGULAR", "ADMIN"))
  @Path("/update/description")
  def updateDatasetDescription(
      modificator: DatasetDescriptionModification,
      @Auth sessionUser: SessionUser
  ): Response = {
    withTransaction(context) { ctx =>
      val uid = sessionUser.getUid
      val dataset = getDatasetByID(ctx, modificator.did)
      if (Datasets.levelOf(ctx, dataset.did, uid) < AccessLevel.Write) {
        throw new ForbiddenException(ERR_USER_HAS_NO_ACCESS_TO_DATASET_MESSAGE)
      }

      // A dataset's description is text, and an empty one where none is given.
      Resources.update(
        ctx,
        dataset.did,
        description = Some(Some(Option(modificator.description).getOrElse("")))
      )
      Response.ok().build()
    }
  }

  @POST
  @Consumes(Array(MediaType.APPLICATION_JSON))
  @Produces(Array(MediaType.APPLICATION_JSON))
  @RolesAllowed(Array("REGULAR", "ADMIN"))
  @Path("/update/contributors")
  def updateDatasetContributors(
      modificator: DatasetContributorsModification,
      @Auth user: SessionUser
  ): Response = {
    withTransaction(context) { ctx =>
      if (Datasets.levelOf(ctx, modificator.did, user.getUid) < AccessLevel.Write) {
        throw new ForbiddenException(ERR_USER_HAS_NO_ACCESS_TO_DATASET_MESSAGE)
      }

      ctx
        .delete(DATASET_CONTRIBUTOR)
        .where(DATASET_CONTRIBUTOR.DID.eq(modificator.did))
        .execute()
      DatasetResource.insertContributors(
        ctx,
        modificator.did,
        modificator.contributors.getOrElse(Nil)
      )

      Response.ok().build()
    }
  }

  @POST
  @Consumes(Array(MediaType.APPLICATION_JSON))
  @Produces(Array(MediaType.APPLICATION_JSON))
  @RolesAllowed(Array("REGULAR", "ADMIN"))
  @Path("/update/name")
  def updateDatasetName(
      modificator: DatasetNameModification,
      @Auth sessionUser: SessionUser
  ): Response = {
    withTransaction(context) { ctx =>
      val uid = sessionUser.getUid
      val dataset = getDatasetByID(ctx, modificator.did)
      if (Datasets.levelOf(ctx, dataset.did, uid) < AccessLevel.Write) {
        throw new ForbiddenException(ERR_USER_HAS_NO_ACCESS_TO_DATASET_MESSAGE)
      }

      validateDatasetName(modificator.name)
      ResourceNaming.requireNameAvailable(
        ctx,
        Datasets,
        dataset.ownerUid,
        modificator.name,
        excludingId = Some(dataset.did)
      )

      failOnDuplicateDatasetName {
        Resources.update(ctx, dataset.did, name = Some(modificator.name))
      }
      Response.ok().build()
    }
  }

  @POST
  @RolesAllowed(Array("REGULAR", "ADMIN"))
  @Path("/{did}/upload")
  @Consumes(Array(MediaType.APPLICATION_OCTET_STREAM))
  def uploadOneFileToDataset(
      @PathParam("did") did: Integer,
      @QueryParam("filePath") encodedFilePath: String,
      @QueryParam("message") message: String,
      fileStream: InputStream,
      @Context headers: HttpHeaders,
      @Auth user: SessionUser
  ): Response = {
    ResourceUploadService.uploadOneFile(
      ResourceStorage.Dataset,
      did,
      encodedFilePath,
      fileStream,
      headers,
      user.getUid
    )
  }

  @GET
  @RolesAllowed(Array("REGULAR", "ADMIN"))
  @Path("/presign-download")
  def getPresignedUrl(
      @QueryParam("filePath") encodedUrl: String,
      @QueryParam("repositoryName") repositoryName: String,
      @QueryParam("commitHash") commitHash: String,
      @Auth user: SessionUser
  ): Response = {
    val uid = user.getUid
    generatePresignedResponse(encodedUrl, repositoryName, commitHash, uid)
  }

  @GET
  @RolesAllowed(Array("REGULAR", "ADMIN"))
  @Path("/presign-download-s3")
  def getPresignedUrlWithS3(
      @QueryParam("filePath") encodedUrl: String,
      @QueryParam("repositoryName") repositoryName: String,
      @QueryParam("commitHash") commitHash: String,
      @Auth user: SessionUser
  ): Response = {
    val uid = user.getUid
    generatePresignedResponse(encodedUrl, repositoryName, commitHash, uid)
  }

  @GET
  @PermitAll
  @Path("/public-presign-download")
  def getPublicPresignedUrl(
      @QueryParam("filePath") encodedUrl: String,
      @QueryParam("repositoryName") repositoryName: String,
      @QueryParam("commitHash") commitHash: String
  ): Response = {
    generatePresignedResponse(encodedUrl, repositoryName, commitHash, null)
  }

  @GET
  @PermitAll
  @Path("/public-presign-download-s3")
  def getPublicPresignedUrlWithS3(
      @QueryParam("filePath") encodedUrl: String,
      @QueryParam("repositoryName") repositoryName: String,
      @QueryParam("commitHash") commitHash: String
  ): Response = {
    generatePresignedResponse(encodedUrl, repositoryName, commitHash, null)
  }

  @DELETE
  @RolesAllowed(Array("REGULAR", "ADMIN"))
  @Path("/{did}/file")
  @Consumes(Array(MediaType.APPLICATION_JSON))
  def deleteDatasetFile(
      @PathParam("did") did: Integer,
      @QueryParam("filePath") encodedFilePath: String,
      @Auth user: SessionUser
  ): Response = {
    ResourceUploadService.deleteStagedFile(
      ResourceStorage.Dataset,
      did,
      encodedFilePath,
      user.getUid
    )
  }

  @POST
  @RolesAllowed(Array("REGULAR", "ADMIN"))
  @Path("/multipart-upload")
  @Consumes(Array(MediaType.APPLICATION_JSON))
  def multipartUpload(
      @QueryParam("type") operationType: String,
      @QueryParam("ownerEmail") ownerEmail: String,
      @QueryParam("datasetName") datasetName: String,
      @QueryParam("filePath") filePath: String,
      @QueryParam("fileSizeBytes") fileSizeBytes: Optional[java.lang.Long],
      @QueryParam("partSizeBytes") partSizeBytes: Optional[java.lang.Long],
      @QueryParam("restart") restart: Optional[java.lang.Boolean],
      @Auth user: SessionUser
  ): Response = {
    val uid = user.getUid
    // Validated before the getDatasetBy round-trip.
    val operation = ResourceUploadService.multipartOperationOrThrow(operationType)
    val dataset = getDatasetBy(ownerEmail, datasetName)

    operation match {
      case "list" => listMultipartUploads(dataset.did, uid)
      case "init" =>
        initMultipartUpload(dataset.did, filePath, fileSizeBytes, partSizeBytes, restart, uid)
      case "finish" => finishMultipartUpload(dataset.did, filePath, uid)
      case _        => abortMultipartUpload(dataset.did, filePath, uid)
    }
  }

  @POST
  @RolesAllowed(Array("REGULAR", "ADMIN"))
  @Consumes(Array(MediaType.APPLICATION_OCTET_STREAM))
  @Path("/multipart-upload/part")
  def uploadPart(
      @QueryParam("ownerEmail") datasetOwnerEmail: String,
      @QueryParam("datasetName") datasetName: String,
      @QueryParam("filePath") encodedFilePath: String,
      @QueryParam("partNumber") partNumber: Int,
      partStream: InputStream,
      @Context headers: HttpHeaders,
      @Auth user: SessionUser
  ): Response = {
    val dataset = getDatasetBy(datasetOwnerEmail, datasetName)
    ResourceUploadService.uploadPart(
      ResourceStorage.Dataset,
      dataset.did,
      user.getUid,
      encodedFilePath,
      partNumber,
      partStream,
      headers
    )
  }

  @POST
  @RolesAllowed(Array("REGULAR", "ADMIN"))
  @Path("/{did}/update/publicity")
  def toggleDatasetPublicity(
      @PathParam("did") did: Integer,
      @Auth sessionUser: SessionUser
  ): Response = {
    withTransaction(context) { ctx =>
      val uid = sessionUser.getUid

      if (Datasets.levelOf(ctx, did, uid) < AccessLevel.Write) {
        throw new ForbiddenException(ERR_USER_HAS_NO_ACCESS_TO_DATASET_MESSAGE)
      }

      val existedDataset = getDatasetByID(ctx, did)
      Resources.update(ctx, did, isPublic = Some(!existedDataset.isPublic))
      Response.ok().build()
    }
  }

  @POST
  @RolesAllowed(Array("REGULAR", "ADMIN"))
  @Path("/{did}/update/downloadable")
  def toggleDatasetDownloadable(
      @PathParam("did") did: Integer,
      @Auth sessionUser: SessionUser
  ): Response = {
    withTransaction(context) { ctx =>
      val uid = sessionUser.getUid

      if (Datasets.levelOf(ctx, did, uid) < AccessLevel.Own) {
        throw new ForbiddenException("Only dataset owners can modify download permissions")
      }

      val existedDataset = getDatasetByID(ctx, did)
      ctx
        .update(DATASET)
        .set(DATASET.IS_DOWNLOADABLE, java.lang.Boolean.valueOf(!existedDataset.isDownloadable))
        .where(DATASET.DID.eq(did))
        .execute()
      Response.ok().build()
    }
  }

  @GET
  @RolesAllowed(Array("REGULAR", "ADMIN"))
  @Path("/{did}/diff")
  def getDatasetDiff(
      @PathParam("did") did: Integer,
      @Auth user: SessionUser
  ): List[Diff] = {
    ResourceUploadService.stagedChanges(ResourceStorage.Dataset, did, user.getUid)
  }

  @POST
  @RolesAllowed(Array("REGULAR", "ADMIN"))
  @Path("/{did}/existing-upload-files")
  @Consumes(Array(MediaType.APPLICATION_JSON))
  def findExistingUploadFiles(
      @PathParam("did") did: Integer,
      request: ExistingUploadFilesRequest,
      @Auth user: SessionUser
  ): Response = {
    ResourceUploadService.matchExistingUploads(
      ResourceStorage.Dataset,
      did,
      user.getUid,
      request,
      ctx => getLatestDatasetVersion(ctx, did).map(_.getVersionHash)
    )
  }

  @PUT
  @RolesAllowed(Array("REGULAR", "ADMIN"))
  @Path("/{did}/diff")
  @Consumes(Array(MediaType.APPLICATION_JSON))
  def resetDatasetFileDiff(
      @PathParam("did") did: Integer,
      @QueryParam("filePath") encodedFilePath: String,
      @Auth user: SessionUser
  ): Response = {
    ResourceUploadService.resetStagedChange(
      ResourceStorage.Dataset,
      did,
      encodedFilePath,
      user.getUid
    )
  }

  /**
    * This method returns a list of DashboardDatasets objects that are accessible by current
    * user: the datasets the access rule lists for them (theirs, shared with them, made in a
    * conversation shared with them), and every public one.
    *
    * @param user the session user
    * @return list of user accessible DashboardDataset objects
    */
  @GET
  @RolesAllowed(Array("REGULAR", "ADMIN"))
  @Path("/list")
  def listDatasets(
      @Auth user: SessionUser
  ): List[DashboardDataset] = {
    val uid = user.getUid
    withTransaction(context)(ctx => {
      ResourceSharing
        .reached(ctx, Datasets, uid, withPublic = true)
        .flatMap { reached =>
          val dataset = Datasets.entryIn(reached.row)
          val listed = DashboardDataset(
            isOwner = reached.level == AccessLevel.Own,
            dataset = dataset,
            accessPrivilege = reached.level.privilege,
            ownerEmail = reached.ownerEmail,
            size = 0
          )
          if (reached.shared) Some(listed)
          else
            // A dataset the user sees only because it is public is listed with its size, and
            // left out when LakeFS cannot size it.
            try {
              Some(
                listed
                  .copy(size = LakeFSStorageClient.retrieveRepositorySize(dataset.repositoryName))
              )
            } catch {
              case e: io.lakefs.clients.sdk.ApiException =>
                logger.error(
                  s"LakeFS ApiException for dataset repository '${dataset.repositoryName}': ${e.getMessage}",
                  e
                )
                None
            }
        }
    })
  }

  @GET
  @RolesAllowed(Array("REGULAR", "ADMIN"))
  @Path("/{did}/version/list")
  def getDatasetVersionList(
      @PathParam("did") did: Integer,
      @Auth user: SessionUser
  ): List[DatasetVersion] = {
    val uid = user.getUid
    withTransaction(context)(ctx => {
      val dataset = getDatasetByID(ctx, did)
      if (Datasets.levelOf(ctx, dataset.did, uid) < AccessLevel.Read) {
        throw new ForbiddenException(ERR_USER_HAS_NO_ACCESS_TO_DATASET_MESSAGE)
      }
      fetchDatasetVersions(ctx, dataset.did)
    })
  }

  @GET
  @PermitAll
  @Path("/{name}/publicVersion/list")
  def getPublicDatasetVersionList(
      @PathParam("name") did: Integer
  ): List[DatasetVersion] = {
    withTransaction(context)(ctx => {
      // The caller is not signed in: nobody, to the access rule, who reads what is public.
      if (Datasets.levelOf(ctx, did, null) < AccessLevel.Read) {
        throw new ForbiddenException(ERR_USER_HAS_NO_ACCESS_TO_DATASET_MESSAGE)
      }
      fetchDatasetVersions(ctx, did)
    })
  }

  @GET
  @RolesAllowed(Array("REGULAR", "ADMIN"))
  @Path("/{did}/version/latest")
  def retrieveLatestDatasetVersion(
      @PathParam("did") did: Integer,
      @Auth user: SessionUser
  ): DashboardDatasetVersion = {
    val uid = user.getUid
    withTransaction(context)(ctx => {
      if (Datasets.levelOf(ctx, did, uid) < AccessLevel.Read) {
        throw new ForbiddenException(ERR_USER_HAS_NO_ACCESS_TO_DATASET_MESSAGE)
      }
      val dataset = getDatasetByID(ctx, did)
      val latestVersion = getLatestDatasetVersion(ctx, did).getOrElse(
        throw new NotFoundException(ERR_DATASET_VERSION_NOT_FOUND_MESSAGE)
      )

      DashboardDatasetVersion(
        latestVersion,
        ResourceUploadService
          .versionRootFileNodes(
            resourceType,
            Datasets.ownerEmailOf(ctx, did),
            dataset.name,
            latestVersion.getName,
            dataset.repositoryName,
            latestVersion.getVersionHash
          )
          ._1
      )
    })
  }

  @GET
  @RolesAllowed(Array("REGULAR", "ADMIN"))
  @Path("/{did}/versionZip")
  def getDatasetVersionZip(
      @PathParam("did") did: Integer,
      @QueryParam("dvid") dvid: Integer, // Dataset version ID, nullable
      @QueryParam("latest") latest: java.lang.Boolean, // Flag to get latest version, nullable
      @Auth user: SessionUser
  ): Response = {

    withTransaction(context) { ctx =>
      if ((dvid != null && latest != null) || (dvid == null && latest == null)) {
        throw new BadRequestException("Specify exactly one: dvid=<ID> OR latest=true")
      }

      // Check read access and download permission
      val uid = user.getUid
      val level = Datasets.levelOf(ctx, did, uid)
      if (level < AccessLevel.Read) {
        throw new ForbiddenException(ERR_USER_HAS_NO_ACCESS_TO_DATASET_MESSAGE)
      }

      // Retrieve dataset and check download permission
      val dataset = getDatasetByID(ctx, did)
      // Non-owners can download if dataset is downloadable and they have read access
      if (level < AccessLevel.Own && !dataset.isDownloadable) {
        throw new ForbiddenException("Dataset download is not allowed")
      }

      // Determine which version to retrieve
      val datasetVersion = if (dvid != null) {
        getDatasetVersionByID(ctx, did, dvid)
      } else if (java.lang.Boolean.TRUE.equals(latest)) {
        getLatestDatasetVersion(ctx, did).getOrElse(
          throw new NotFoundException(ERR_DATASET_VERSION_NOT_FOUND_MESSAGE)
        )
      } else {
        throw new BadRequestException("Invalid parameters")
      }

      ResourceUploadService.versionZipResponse(
        dataset.repositoryName,
        datasetVersion.getVersionHash,
        dataset.name,
        datasetVersion.getName
      )
    }
  }

  @GET
  @RolesAllowed(Array("REGULAR", "ADMIN"))
  @Path("/{did}/version/{dvid}/rootFileNodes")
  def retrieveDatasetVersionRootFileNodes(
      @PathParam("did") did: Integer,
      @PathParam("dvid") dvid: Integer,
      @Auth user: SessionUser
  ): DatasetVersionRootFileNodesResponse = {
    val uid = user.getUid
    withTransaction(context)(ctx => fetchDatasetVersionRootFileNodes(ctx, did, dvid, Some(uid)))
  }

  @GET
  @PermitAll
  @Path("/{did}/publicVersion/{dvid}/rootFileNodes")
  def retrievePublicDatasetVersionRootFileNodes(
      @PathParam("did") did: Integer,
      @PathParam("dvid") dvid: Integer
  ): DatasetVersionRootFileNodesResponse = {
    withTransaction(context)(ctx => fetchDatasetVersionRootFileNodes(ctx, did, dvid, None))
  }

  @GET
  @RolesAllowed(Array("REGULAR", "ADMIN"))
  @Path("/{did}")
  def getDataset(
      @PathParam("did") did: Integer,
      @Auth user: SessionUser
  ): DashboardDataset = {
    val uid = user.getUid
    withTransaction(context)(ctx => getDashboardDataset(ctx, did, Some(uid)))
  }

  @GET
  @PermitAll
  @Path("/public/{did}")
  def getPublicDataset(
      @PathParam("did") did: Integer
  ): DashboardDataset = {
    withTransaction(context)(ctx => getDashboardDataset(ctx, did, None))
  }

  /**
    * This method returns all owner user names of the dataset that the user has access to
    *
    * @return OwnerName[]
    */
  @GET
  @RolesAllowed(Array("REGULAR", "ADMIN"))
  @Path("/user-dataset-owners")
  def retrieveOwners(@Auth user: SessionUser): util.List[String] =
    withTransaction(context)(ctx => ResourceSharing.ownerEmails(ctx, Datasets, user.getUid))

  /** @see [[ResourceNaming.validateName]] */
  private def validateDatasetName(name: String): Unit =
    ResourceNaming.validateName(Datasets.label, name)

  /** @see [[ResourceNaming.failOnDuplicateName]] */
  private[resource] def failOnDuplicateDatasetName[T](op: => T): T =
    ResourceNaming.failOnDuplicateName(Datasets.label)(op)

  private def fetchDatasetVersions(ctx: DSLContext, did: Integer): List[DatasetVersion] = {
    ctx
      .selectFrom(DATASET_VERSION)
      .where(DATASET_VERSION.DID.eq(did))
      .orderBy(DATASET_VERSION.CREATION_TIME.desc()) // Change to .asc() for ascending order
      .fetchInto(classOf[DatasetVersion])
      .asScala
      .toList
  }

  private def fetchDatasetVersionRootFileNodes(
      ctx: DSLContext,
      did: Integer,
      dvid: Integer,
      uid: Option[Integer]
  ): DatasetVersionRootFileNodesResponse = {
    val dataset = getDashboardDataset(ctx, did, uid)
    val datasetVersion = getDatasetVersionByID(ctx, did, dvid)
    val (nodes, size) = ResourceUploadService.versionRootFileNodes(
      resourceType,
      dataset.ownerEmail,
      dataset.dataset.name,
      datasetVersion.getName,
      dataset.dataset.repositoryName,
      datasetVersion.getVersionHash
    )
    DatasetVersionRootFileNodesResponse(nodes, size)
  }

  // === Multipart helpers ===

  private def getDatasetBy(ownerEmail: String, datasetName: String): DatasetEntry =
    Datasets
      .find(context, ownerEmail, datasetName)
      .getOrElse(throw new BadRequestException("Dataset not found"))

  /**
    * Updates the cover image for a dataset.
    *
    * @param did Dataset ID
    * @param request Cover image request containing the relative file path
    * @param sessionUser Authenticated user session
    * @return Response with updated cover image path
    *
    * Expected coverImage format: "version/folder/image.jpg" (relative to dataset root)
    */
  @POST
  @RolesAllowed(Array("REGULAR", "ADMIN"))
  @Path("/{did}/update/cover")
  @Consumes(Array(MediaType.APPLICATION_JSON))
  def updateDatasetCoverImage(
      @PathParam("did") did: Integer,
      request: CoverImageRequest,
      @Auth sessionUser: SessionUser
  ): Response = {
    withTransaction(context) { ctx =>
      val uid = sessionUser.getUid
      val dataset = getDatasetByID(ctx, did)
      if (Datasets.levelOf(ctx, did, uid) < AccessLevel.Write) {
        throw new ForbiddenException(ERR_USER_HAS_NO_ACCESS_TO_DATASET_MESSAGE)
      }

      val normalized =
        CoverImageUtils.validatePathOrThrow(request.coverImage, COVER_IMAGE_MAX_PATH_LENGTH)

      val document = CoverImageUtils.openCoverOrBadRequest(
        resourceType,
        Datasets.ownerEmailOf(ctx, did),
        dataset.name,
        normalized
      )
      CoverImageUtils.requireWithinSizeLimit(CoverImageUtils.fileSizeOf(document, normalized))

      ctx
        .update(DATASET)
        .set(DATASET.COVER_IMAGE, normalized)
        .where(DATASET.DID.eq(did))
        .execute()
      Response.ok(Map("coverImage" -> normalized)).build()
    }
  }

  /**
    * Get the cover image for a dataset.
    * Returns a 307 redirect to the presigned S3 URL.
    *
    * @param did Dataset ID
    * @return 307 Temporary Redirect to cover image
    */
  @GET
  @PermitAll
  @Path("/{did}/cover")
  def getDatasetCover(
      @PathParam("did") did: Integer,
      @Auth sessionUser: Optional[SessionUser]
  ): Response = {
    withTransaction(context) { ctx =>
      val dataset = requireReadAccess(ctx, did, sessionUser.toScala.map(_.getUid))

      val coverImage = Option(dataset.coverImage).getOrElse(
        throw new NotFoundException("No cover image")
      )

      val document = CoverImageUtils
        .openCover(resourceType, Datasets.ownerEmailOf(ctx, did), dataset.name, coverImage)
        .getOrElse(throw new NotFoundException("No cover image"))

      Response
        .temporaryRedirect(new URI(CoverImageUtils.presignedUrl(document, coverImage)))
        .build()
    }
  }

  /**
    * Get a presigned S3 URL for the dataset cover image as JSON.
    * JWT-aware variant of GET /{did}/cover; required for private datasets
    * since `<img src>` cannot attach the Authorization header.
    */
  @GET
  @PermitAll
  @Path("/{did}/cover-url")
  @Produces(Array(MediaType.APPLICATION_JSON))
  def getDatasetCoverUrl(
      @PathParam("did") did: Integer,
      @Auth sessionUser: Optional[SessionUser]
  ): Response = {
    withTransaction(context) { ctx =>
      val dataset = requireReadAccess(ctx, did, sessionUser.toScala.map(_.getUid))

      Option(dataset.coverImage) match {
        case None =>
          Response.ok(Map("url" -> null)).build()
        case Some(coverImage) =>
          val url = CoverImageUtils
            .openCover(resourceType, Datasets.ownerEmailOf(ctx, did), dataset.name, coverImage)
            .map(CoverImageUtils.presignedUrl(_, coverImage))
          Response.ok(Map("url" -> url.orNull)).build()
      }
    }
  }
}
