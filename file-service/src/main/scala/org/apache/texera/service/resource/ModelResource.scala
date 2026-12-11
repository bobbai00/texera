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
import org.apache.texera.amber.core.storage.util.LakeFSStorageClient
import org.apache.texera.amber.core.storage.{ModelEntry, Models, ResourceType}
import org.apache.texera.auth.SessionUser
import org.apache.texera.common.config.StorageConfig
import org.apache.texera.dao.SqlServer
import org.apache.texera.dao.SqlServer.withTransaction
import org.apache.texera.dao.jooq.generated.tables.Model.MODEL
import org.apache.texera.dao.jooq.generated.tables.ModelVersion.MODEL_VERSION
import org.apache.texera.dao.jooq.generated.tables.pojos.ModelVersion
import org.apache.texera.resource.{AccessLevel, Resources, Versions}
import org.apache.texera.service.`type`.{Diff, ExistingUploadFilesRequest, LakeFSFileNode}
import org.apache.texera.service.resource.ModelResource.{context, _}
import org.apache.texera.service.util.CoverImageUtils
import org.apache.texera.service.util.CoverImageUtils.CoverImageRequest
import org.apache.texera.service.util.S3StorageClient
import org.apache.texera.service.util.LakeFSExceptionHandler.withLakeFSErrorHandling
import org.jooq.{DSLContext, EnumType}

import java.io.InputStream
import java.net.URI
import java.util.Optional
import scala.jdk.CollectionConverters._
import scala.jdk.OptionConverters._

object ModelResource {

  // MVP supports a single framework; stored on the model so later frameworks can be added.
  // Callers may omit the framework; it is a display label, not a validation gate for files.
  val DEFAULT_FRAMEWORK = "pytorch"

  // Metadata, not file checks: a loader dispatches on these, so an unknown value is
  // rejected up front. "other" is in both sets so an unnamed one never blocks an upload.
  val SUPPORTED_FRAMEWORKS: Set[String] =
    Set("pytorch", "tensorflow", "onnx", "sklearn", "other")

  val SUPPORTED_FORMATS: Set[String] =
    Set(
      "torchscript",
      "state-dict",
      "safetensors",
      "onnx",
      "savedmodel",
      "joblib",
      "pickle",
      "other"
    )

  private def validateLabel(field: String, value: String, allowed: Set[String]): Unit = {
    if (!allowed.contains(value)) {
      throw new BadRequestException(
        s"Unsupported $field '$value'. Supported values: ${allowed.toList.sorted.mkString(", ")}."
      )
    }
  }

  /**
    * Trims a framework/format label, treats blank as absent, validates the rest.
    * Shared by create and update so the edit form cannot reject what create accepted.
    */
  private def normalizeLabel(
      field: String,
      value: String,
      allowed: Set[String]
  ): Option[String] = {
    val normalized = Option(value).map(_.trim).filter(_.nonEmpty)
    normalized.foreach(validateLabel(field, _, allowed))
    normalized
  }

  // Matches model_version.name VARCHAR(128).
  private val MAX_VERSION_NAME_LENGTH = 128

  private def context =
    SqlServer
      .getInstance()
      .createDSLContext()

  /**
    * Helper function to get the model from DB using mid. An id of another kind of resource
    * names no model.
    */
  private def getModelByID(ctx: DSLContext, mid: Integer): ModelEntry =
    Models.find(ctx, mid).getOrElse(throw new NotFoundException(f"Model $mid not found"))

  /**
    * Helper function to get the model version from DB using mvid
    */
  /** Scoped to `mid`: the access check runs against `mid`, so an unscoped lookup would
    * resolve another model's version through this repository.
    */
  private def getModelVersionByID(ctx: DSLContext, mid: Integer, mvid: Integer): ModelVersion = {
    val version = ctx
      .selectFrom(MODEL_VERSION)
      .where(MODEL_VERSION.MVID.eq(mvid).and(MODEL_VERSION.MID.eq(mid)))
      .fetchOneInto(classOf[ModelVersion])
    if (version == null) {
      throw new NotFoundException("Model Version not found")
    }
    version
  }

  /**
    * Helper function to get the latest model version from the DB
    */
  private def getLatestModelVersion(ctx: DSLContext, mid: Integer): Option[ModelVersion] = {
    ctx
      .selectFrom(MODEL_VERSION)
      .where(MODEL_VERSION.MID.eq(mid))
      .orderBy(MODEL_VERSION.CREATION_TIME.desc())
      .limit(1)
      .fetchOptionalInto(classOf[ModelVersion])
      .toScala
  }

  /**
    * @param accessPrivilege what the user may do with the model, in the words of an access
    *                        list: WRITE for whoever may change it, its owner among them
    */
  case class DashboardModel(
      model: ModelEntry,
      ownerEmail: String,
      accessPrivilege: EnumType,
      isOwner: Boolean,
      size: Long
  )

  case class CreateModelRequest(
      modelName: String,
      modelDescription: String,
      isModelPublic: Boolean,
      isModelDownloadable: Boolean,
      framework: String,
      format: String
  )

  case class ModelDescriptionModification(mid: Integer, description: String)

  case class ModelNameModification(mid: Integer, name: String)

  case class ModelFrameworkModification(mid: Integer, framework: String)

  case class ModelFormatModification(mid: Integer, format: String)

  case class DashboardModelVersion(
      modelVersion: ModelVersion,
      fileNodes: List[LakeFSFileNode]
  )

  case class ModelVersionRootFileNodesResponse(
      fileNodes: List[LakeFSFileNode],
      size: Long
  )
}

@Produces(Array(MediaType.APPLICATION_JSON))
@Path("/model")
class ModelResource extends LazyLogging with ResourceUploadSupport {
  private val ERR_USER_HAS_NO_ACCESS_TO_MODEL_MESSAGE = "User has no access to this model"
  private val ERR_MODEL_VERSION_NOT_FOUND_MESSAGE = "The version of the model not found"

  override protected def resourceStorage = ResourceStorage.Model

  /**
    * The model with what the caller may do with it, when they may read it: a caller who is not
    * signed in is nobody to the access rule, and reads what is public. Shared with
    * getDashboardModel so the cover endpoints cannot drift from it.
    */
  private def readableModel(
      ctx: DSLContext,
      mid: Integer,
      requesterUid: Option[Integer]
  ): (ModelEntry, AccessLevel) = {
    val model = getModelByID(ctx, mid)
    val level = Models.levelOf(ctx, mid, requesterUid.orNull)
    if (level < AccessLevel.Read) {
      throw new ForbiddenException(ERR_USER_HAS_NO_ACCESS_TO_MODEL_MESSAGE)
    }
    (model, level)
  }

  /**
    * Helper function to get the model from DB with additional information including
    * user access privilege and owner email
    */
  private def getDashboardModel(
      ctx: DSLContext,
      mid: Integer,
      requesterUid: Option[Integer]
  ): DashboardModel = {
    val (targetModel, level) = readableModel(ctx, mid, requesterUid)

    DashboardModel(
      targetModel,
      Models.ownerEmailOf(ctx, mid),
      level.privilege,
      level == AccessLevel.Own,
      withLakeFSErrorHandling(s"retrieving the size of model '${targetModel.name}'") {
        LakeFSStorageClient.retrieveRepositorySize(targetModel.repositoryName)
      }
    )
  }

  @POST
  @RolesAllowed(Array("REGULAR", "ADMIN"))
  @Path("/create")
  @Consumes(Array(MediaType.APPLICATION_JSON))
  def createModel(
      request: CreateModelRequest,
      @Auth user: SessionUser,
      @HeaderParam(Resources.ConversationHeader) conversation: Integer = null,
      @HeaderParam(Resources.ProjectHeader) project: Integer = null
  ): DashboardModel = {

    withTransaction(context) { ctx =>
      val uid = user.getUid

      val modelName = request.modelName

      ResourceNaming.validateName(Models.label, modelName)
      ResourceNaming.requireNameAvailable(ctx, Models, uid, modelName)

      val framework = normalizeLabel("framework", request.framework, SUPPORTED_FRAMEWORKS)
        .getOrElse(DEFAULT_FRAMEWORK)
      val format = normalizeLabel("format", request.format, SUPPORTED_FORMATS)

      // The model's resource row and its own row; its owner is not on its access list. A
      // conversation or a project the caller may not write in is refused here, before anything
      // is made.
      val mid = ResourceNaming.failOnDuplicateName(Models.label) {
        Models.create(
          ctx,
          uid,
          modelName,
          request.modelDescription,
          request.isModelPublic,
          request.isModelDownloadable,
          framework,
          format.orNull,
          Option(conversation),
          Option(project)
        )
      }

      // Initialize the repository in LakeFS
      val repositoryName = s"model-$mid"
      try {
        withLakeFSErrorHandling(s"creating the repository of model '$modelName'") {
          LakeFSStorageClient.initRepo(repositoryName)
        }
      } catch {
        case e: Exception =>
          // take the model back so a failed LakeFS init leaves no orphan row
          Models.delete(ctx, mid)
          e match {
            case web: WebApplicationException => throw web
            case other =>
              throw new WebApplicationException(
                s"Failed to create the model: ${other.getMessage}"
              )
          }
      }

      LakeFSStorageClient.withRepoRollback(repositoryName) {
        // update repository name of the created model
        ctx
          .update(MODEL)
          .set(MODEL.REPOSITORY_NAME, repositoryName)
          .where(MODEL.MID.eq(mid))
          .execute()

        DashboardModel(
          getModelByID(ctx, mid),
          user.getEmail,
          AccessLevel.Own.privilege,
          isOwner = true,
          0
        )
      }
    }
  }

  @DELETE
  @RolesAllowed(Array("REGULAR", "ADMIN"))
  @Path("/{mid}")
  def deleteModel(@PathParam("mid") mid: Integer, @Auth user: SessionUser): Response = {
    val uid = user.getUid
    withTransaction(context) { ctx =>
      val model = getModelByID(ctx, mid)
      if (Models.levelOf(ctx, model.mid, uid) < AccessLevel.Own) {
        // throw the exception that user has no access to certain model
        throw new ForbiddenException(ERR_USER_HAS_NO_ACCESS_TO_MODEL_MESSAGE)
      }
      withLakeFSErrorHandling(s"deleting the repository of model '${model.name}'") {
        LakeFSStorageClient.deleteRepo(model.repositoryName)
      }
      // delete the directory on S3
      if (S3StorageClient.directoryExists(StorageConfig.lakefsBucketName, model.repositoryName)) {
        S3StorageClient.deleteDirectory(StorageConfig.lakefsBucketName, model.repositoryName)
      }

      // delete the model from the DB: its resource row, and its own row with it
      Models.delete(ctx, model.mid)

      Response.ok().build()
    }
  }

  @POST
  @Consumes(Array(MediaType.APPLICATION_JSON))
  @Produces(Array(MediaType.APPLICATION_JSON))
  @RolesAllowed(Array("REGULAR", "ADMIN"))
  @Path("/update/description")
  def updateModelDescription(
      modificator: ModelDescriptionModification,
      @Auth sessionUser: SessionUser
  ): Response = {
    withTransaction(context) { ctx =>
      val uid = sessionUser.getUid
      val model = getModelByID(ctx, modificator.mid)
      if (Models.levelOf(ctx, model.mid, uid) < AccessLevel.Write) {
        throw new ForbiddenException(ERR_USER_HAS_NO_ACCESS_TO_MODEL_MESSAGE)
      }

      // A model's description is text, and an empty one where none is given.
      Resources.update(
        ctx,
        model.mid,
        description = Some(Some(Option(modificator.description).getOrElse("")))
      )
      Response.ok().build()
    }
  }

  @POST
  @Consumes(Array(MediaType.APPLICATION_JSON))
  @Produces(Array(MediaType.APPLICATION_JSON))
  @RolesAllowed(Array("REGULAR", "ADMIN"))
  @Path("/update/framework")
  def updateModelFramework(
      modificator: ModelFrameworkModification,
      @Auth sessionUser: SessionUser
  ): Response = {
    withTransaction(context) { ctx =>
      val model = getModelByID(ctx, modificator.mid)
      if (Models.levelOf(ctx, model.mid, sessionUser.getUid) < AccessLevel.Write) {
        throw new ForbiddenException(ERR_USER_HAS_NO_ACCESS_TO_MODEL_MESSAGE)
      }

      val framework = normalizeLabel("framework", modificator.framework, SUPPORTED_FRAMEWORKS)
        .getOrElse(DEFAULT_FRAMEWORK)
      ctx.update(MODEL).set(MODEL.FRAMEWORK, framework).where(MODEL.MID.eq(model.mid)).execute()
      Response.ok().build()
    }
  }

  @POST
  @Consumes(Array(MediaType.APPLICATION_JSON))
  @Produces(Array(MediaType.APPLICATION_JSON))
  @RolesAllowed(Array("REGULAR", "ADMIN"))
  @Path("/update/format")
  def updateModelFormat(
      modificator: ModelFormatModification,
      @Auth sessionUser: SessionUser
  ): Response = {
    withTransaction(context) { ctx =>
      val model = getModelByID(ctx, modificator.mid)
      if (Models.levelOf(ctx, model.mid, sessionUser.getUid) < AccessLevel.Write) {
        throw new ForbiddenException(ERR_USER_HAS_NO_ACCESS_TO_MODEL_MESSAGE)
      }

      val format = normalizeLabel("format", modificator.format, SUPPORTED_FORMATS).orNull
      ctx.update(MODEL).set(MODEL.FORMAT, format).where(MODEL.MID.eq(model.mid)).execute()
      Response.ok().build()
    }
  }

  @POST
  @Consumes(Array(MediaType.APPLICATION_JSON))
  @Produces(Array(MediaType.APPLICATION_JSON))
  @RolesAllowed(Array("REGULAR", "ADMIN"))
  @Path("/update/name")
  def updateModelName(
      modificator: ModelNameModification,
      @Auth sessionUser: SessionUser
  ): Response = {
    withTransaction(context) { ctx =>
      val uid = sessionUser.getUid
      val model = getModelByID(ctx, modificator.mid)
      if (Models.levelOf(ctx, model.mid, uid) < AccessLevel.Write) {
        throw new ForbiddenException(ERR_USER_HAS_NO_ACCESS_TO_MODEL_MESSAGE)
      }

      ResourceNaming.validateName(Models.label, modificator.name)
      ResourceNaming.requireNameAvailable(
        ctx,
        Models,
        model.ownerUid,
        modificator.name,
        excludingId = Some(model.mid)
      )

      ResourceNaming.failOnDuplicateName(Models.label) {
        Resources.update(ctx, model.mid, name = Some(modificator.name))
      }
      Response.ok().build()
    }
  }

  @POST
  @RolesAllowed(Array("REGULAR", "ADMIN"))
  @Path("/{mid}/update/publicity")
  def toggleModelPublicity(
      @PathParam("mid") mid: Integer,
      @Auth sessionUser: SessionUser
  ): Response = {
    withTransaction(context) { ctx =>
      val uid = sessionUser.getUid

      if (Models.levelOf(ctx, mid, uid) < AccessLevel.Write) {
        throw new ForbiddenException(ERR_USER_HAS_NO_ACCESS_TO_MODEL_MESSAGE)
      }

      val existedModel = getModelByID(ctx, mid)
      Resources.update(ctx, mid, isPublic = Some(!existedModel.isPublic))
      Response.ok().build()
    }
  }

  @POST
  @RolesAllowed(Array("REGULAR", "ADMIN"))
  @Path("/{mid}/update/downloadable")
  def toggleModelDownloadable(
      @PathParam("mid") mid: Integer,
      @Auth sessionUser: SessionUser
  ): Response = {
    withTransaction(context) { ctx =>
      val uid = sessionUser.getUid

      if (Models.levelOf(ctx, mid, uid) < AccessLevel.Own) {
        throw new ForbiddenException("Only model owners can modify download permissions")
      }

      val existedModel = getModelByID(ctx, mid)
      ctx
        .update(MODEL)
        .set(MODEL.IS_DOWNLOADABLE, java.lang.Boolean.valueOf(!existedModel.isDownloadable))
        .where(MODEL.MID.eq(mid))
        .execute()
      Response.ok().build()
    }
  }

  /**
    * The models the access rule lists for the user: theirs, shared with them, and made in a
    * conversation shared with them; with `includePublic`, every public model too.
    *
    * Your Work lists the first ones only: the hub lists the public ones, and `getPublicModel`
    * reads one. A picker choosing a model to read, such as a UDF's `Resource.MODEL` parameter,
    * passes `includePublic=true`, as `/dataset/list` does always.
    */
  @GET
  @RolesAllowed(Array("REGULAR", "ADMIN"))
  @Path("/list")
  def listModels(
      @Auth user: SessionUser,
      @QueryParam("includePublic") @DefaultValue("false") includePublic: Boolean = false
  ): List[DashboardModel] = {
    val uid = user.getUid
    withTransaction(context)(ctx => {
      ResourceSharing
        .reached(ctx, Models, uid, withPublic = includePublic)
        .map { reached =>
          val model = Models.entryIn(reached.row)
          DashboardModel(
            isOwner = reached.level == AccessLevel.Own,
            model = model,
            accessPrivilege = reached.level.privilege,
            ownerEmail = reached.ownerEmail,
            size = repositorySizeOrZero(model)
          )
        }
    })
  }

  @GET
  @RolesAllowed(Array("REGULAR", "ADMIN"))
  @Path("/{mid}")
  def getModel(
      @PathParam("mid") mid: Integer,
      @Auth user: SessionUser
  ): DashboardModel = {
    val uid = user.getUid
    withTransaction(context)(ctx => getDashboardModel(ctx, mid, Some(uid)))
  }

  @GET
  @PermitAll
  @Path("/public/{mid}")
  def getPublicModel(
      @PathParam("mid") mid: Integer
  ): DashboardModel = {
    withTransaction(context)(ctx => getDashboardModel(ctx, mid, None))
  }

  @GET
  @RolesAllowed(Array("REGULAR", "ADMIN"))
  @Path("/{mid}/versionZip")
  def getModelVersionZip(
      @PathParam("mid") mid: Integer,
      @QueryParam("mvid") mvid: Integer,
      @QueryParam("latest") latest: java.lang.Boolean,
      @Auth user: SessionUser
  ): Response =
    withTransaction(context) { ctx =>
      if ((mvid != null && latest != null) || (mvid == null && latest == null)) {
        throw new BadRequestException("Specify exactly one: mvid=<ID> OR latest=true")
      }

      val uid = user.getUid
      val level = Models.levelOf(ctx, mid, uid)
      if (level < AccessLevel.Read) {
        throw new ForbiddenException(ERR_USER_HAS_NO_ACCESS_TO_MODEL_MESSAGE)
      }

      val model = getModelByID(ctx, mid)
      // Non-owners may download only while the owner leaves the model downloadable.
      if (level < AccessLevel.Own && !model.isDownloadable) {
        throw new ForbiddenException("Model download is not allowed")
      }

      // latest=false is not "give me the latest": only TRUE selects it, anything else is a 400.
      val modelVersion =
        if (mvid != null) getModelVersionByID(ctx, mid, mvid)
        else if (java.lang.Boolean.TRUE.equals(latest))
          getLatestModelVersion(ctx, mid).getOrElse(
            throw new NotFoundException(ERR_MODEL_VERSION_NOT_FOUND_MESSAGE)
          )
        else throw new BadRequestException("Invalid parameters")

      ResourceUploadService.versionZipResponse(
        model.repositoryName,
        modelVersion.getVersionHash,
        model.name,
        modelVersion.getName
      )
    }

  /** Owner facet for the model list page. */
  @GET
  @RolesAllowed(Array("REGULAR", "ADMIN"))
  @Path("/user-model-owners")
  def retrieveOwners(@Auth user: SessionUser): java.util.List[String] =
    withTransaction(context)(ctx => ResourceSharing.ownerEmails(ctx, Models, user.getUid))

  // ===========================================================================
  // Staged changes
  // ===========================================================================

  @GET
  @RolesAllowed(Array("REGULAR", "ADMIN"))
  @Path("/{mid}/diff")
  def getModelDiff(
      @PathParam("mid") mid: Integer,
      @Auth user: SessionUser
  ): List[Diff] =
    ResourceUploadService.stagedChanges(ResourceStorage.Model, mid, user.getUid)

  @PUT
  @RolesAllowed(Array("REGULAR", "ADMIN"))
  @Path("/{mid}/diff")
  def resetModelFileDiff(
      @PathParam("mid") mid: Integer,
      @QueryParam("filePath") encodedFilePath: String,
      @Auth user: SessionUser
  ): Response =
    ResourceUploadService.resetStagedChange(
      ResourceStorage.Model,
      mid,
      encodedFilePath,
      user.getUid
    )

  @POST
  @RolesAllowed(Array("REGULAR", "ADMIN"))
  @Path("/{mid}/existing-upload-files")
  @Consumes(Array(MediaType.APPLICATION_JSON))
  def findExistingUploadFiles(
      @PathParam("mid") mid: Integer,
      request: ExistingUploadFilesRequest,
      @Auth user: SessionUser
  ): Response =
    ResourceUploadService.matchExistingUploads(
      ResourceStorage.Model,
      mid,
      user.getUid,
      request,
      ctx => getLatestModelVersion(ctx, mid).map(_.getVersionHash)
    )

  // ===========================================================================
  // Presigned downloads
  // ===========================================================================

  /** Size of a model's LakeFS repository, or 0 if LakeFS cannot answer. */
  private def repositorySizeOrZero(model: ModelEntry): Long = {
    try {
      LakeFSStorageClient.retrieveRepositorySize(model.repositoryName)
    } catch {
      case e: io.lakefs.clients.sdk.ApiException =>
        logger.error(
          s"LakeFS ApiException for model repository '${model.repositoryName}': ${e.getMessage}",
          e
        )
        0L
    }
  }

  @GET
  @RolesAllowed(Array("REGULAR", "ADMIN"))
  @Path("/presign-download")
  def getPresignedUrl(
      @QueryParam("filePath") encodedUrl: String,
      @QueryParam("repositoryName") repositoryName: String,
      @QueryParam("commitHash") commitHash: String,
      @Auth user: SessionUser
  ): Response =
    generatePresignedResponse(encodedUrl, repositoryName, commitHash, user.getUid)

  @GET
  @RolesAllowed(Array("REGULAR", "ADMIN"))
  @Path("/presign-download-s3")
  def getPresignedUrlWithS3(
      @QueryParam("filePath") encodedUrl: String,
      @QueryParam("repositoryName") repositoryName: String,
      @QueryParam("commitHash") commitHash: String,
      @Auth user: SessionUser
  ): Response =
    generatePresignedResponse(encodedUrl, repositoryName, commitHash, user.getUid)

  @GET
  @PermitAll
  @Path("/public-presign-download")
  def getPublicPresignedUrl(
      @QueryParam("filePath") encodedUrl: String,
      @QueryParam("repositoryName") repositoryName: String,
      @QueryParam("commitHash") commitHash: String
  ): Response =
    generatePresignedResponse(encodedUrl, repositoryName, commitHash, null)

  @GET
  @PermitAll
  @Path("/public-presign-download-s3")
  def getPublicPresignedUrlWithS3(
      @QueryParam("filePath") encodedUrl: String,
      @QueryParam("repositoryName") repositoryName: String,
      @QueryParam("commitHash") commitHash: String
  ): Response =
    generatePresignedResponse(encodedUrl, repositoryName, commitHash, null)

  // ===========================================================================
  // Versioning
  // ===========================================================================

  @POST
  @RolesAllowed(Array("REGULAR", "ADMIN"))
  @Path("/{mid}/version/create")
  @Consumes(Array(MediaType.TEXT_PLAIN))
  def createModelVersion(
      versionName: String,
      @PathParam("mid") mid: Integer,
      @Auth user: SessionUser
  ): DashboardModelVersion = {
    val uid = user.getUid
    withTransaction(context) { ctx =>
      if (Models.levelOf(ctx, mid, uid) < AccessLevel.Write) {
        throw new ForbiddenException(ERR_USER_HAS_NO_ACCESS_TO_MODEL_MESSAGE)
      }

      ResourceNaming.validateVersionDescription(versionName)

      val model = getModelByID(ctx, mid)
      val modelName = model.name
      val repositoryName = model.repositoryName

      // Check if there are any changes in LakeFS before creating a new version
      val diffs = withLakeFSErrorHandling {
        LakeFSStorageClient.retrieveUncommittedObjects(repoName = repositoryName)
      }

      if (diffs.isEmpty) {
        throw new WebApplicationException(
          "No changes detected in model. Version creation aborted.",
          Response.Status.BAD_REQUEST
        )
      }

      // The version's number within the model, which its name starts with. Taking it holds the
      // model's resource row until this transaction ends, so two versions made at once are
      // numbered, and committed, one after the other.
      val versionNumber = Versions.next(ctx, mid, MODEL_VERSION.MID, MODEL_VERSION.VNO)

      val sanitizedVersionName = Option(versionName).filter(_.nonEmpty).getOrElse("")
      val newVersionName = if (sanitizedVersionName.isEmpty) {
        s"v$versionNumber"
      } else {
        s"v$versionNumber - $sanitizedVersionName"
      }

      // Before the commit: the commit is outside this transaction, so a name the insert
      // rejects would leave a commit no version points at and strand the staged file.
      if (newVersionName.length > MAX_VERSION_NAME_LENGTH) {
        throw new BadRequestException(
          s"Version name is too long: ${newVersionName.length} characters, " +
            s"maximum is $MAX_VERSION_NAME_LENGTH."
        )
      }

      // Create a commit in LakeFS
      val commit = withLakeFSErrorHandling {
        LakeFSStorageClient.createCommit(
          repoName = repositoryName,
          branch = "main",
          commitMessage = s"Created model version: $newVersionName"
        )
      }

      if (commit == null || commit.getId == null) {
        throw new WebApplicationException(
          "Failed to create commit in LakeFS. Version creation aborted.",
          Response.Status.INTERNAL_SERVER_ERROR
        )
      }

      // Create a new model version entry in the database
      val modelVersion = new ModelVersion()
      modelVersion.setMid(mid)
      modelVersion.setVno(versionNumber)
      modelVersion.setCreatorUid(uid)
      modelVersion.setName(newVersionName)
      modelVersion.setVersionHash(commit.getId) // Store LakeFS version hash

      val insertedVersion = ctx
        .insertInto(MODEL_VERSION)
        .set(ctx.newRecord(MODEL_VERSION, modelVersion))
        .returning()
        .fetchOne()
        .into(classOf[ModelVersion])

      // Retrieve committed file structure
      val fileNodes = withLakeFSErrorHandling {
        LakeFSStorageClient.retrieveObjectsOfVersion(repositoryName, commit.getId)
      }

      DashboardModelVersion(
        insertedVersion,
        LakeFSFileNode
          .fromLakeFSRepositoryCommittedObjects(
            ResourceType.Model,
            Map((Models.ownerEmailOf(ctx, mid), modelName, newVersionName) -> fileNodes)
          )
      )
    }
  }

  @GET
  @RolesAllowed(Array("REGULAR", "ADMIN"))
  @Path("/{mid}/version/list")
  def getModelVersionList(
      @PathParam("mid") mid: Integer,
      @Auth user: SessionUser
  ): List[ModelVersion] = {
    val uid = user.getUid
    withTransaction(context)(ctx => {
      val model = getModelByID(ctx, mid)
      if (Models.levelOf(ctx, model.mid, uid) < AccessLevel.Read) {
        throw new ForbiddenException(ERR_USER_HAS_NO_ACCESS_TO_MODEL_MESSAGE)
      }
      fetchModelVersions(ctx, model.mid)
    })
  }

  /** Version list of a public model, for a logged-out visitor on a hub model page. */
  @GET
  @PermitAll
  @Path("/{mid}/publicVersion/list")
  def getPublicModelVersionList(
      @PathParam("mid") mid: Integer
  ): List[ModelVersion] = {
    withTransaction(context)(ctx => {
      val model = getModelByID(ctx, mid)
      // The caller is not signed in: nobody, to the access rule, who reads what is public.
      if (Models.levelOf(ctx, model.mid, null) < AccessLevel.Read) {
        throw new ForbiddenException(ERR_USER_HAS_NO_ACCESS_TO_MODEL_MESSAGE)
      }
      fetchModelVersions(ctx, model.mid)
    })
  }

  @GET
  @RolesAllowed(Array("REGULAR", "ADMIN"))
  @Path("/{mid}/version/latest")
  def retrieveLatestModelVersion(
      @PathParam("mid") mid: Integer,
      @Auth user: SessionUser
  ): DashboardModelVersion = {
    val uid = user.getUid
    withTransaction(context)(ctx => {
      if (Models.levelOf(ctx, mid, uid) < AccessLevel.Read) {
        throw new ForbiddenException(ERR_USER_HAS_NO_ACCESS_TO_MODEL_MESSAGE)
      }
      val latestVersion = getLatestModelVersion(ctx, mid).getOrElse(
        throw new NotFoundException(ERR_MODEL_VERSION_NOT_FOUND_MESSAGE)
      )
      DashboardModelVersion(latestVersion, versionRootFileNodes(ctx, mid, latestVersion))
    })
  }

  @GET
  @RolesAllowed(Array("REGULAR", "ADMIN"))
  @Path("/{mid}/version/{mvid}/rootFileNodes")
  def retrieveModelVersionRootFileNodes(
      @PathParam("mid") mid: Integer,
      @PathParam("mvid") mvid: Integer,
      @Auth user: SessionUser
  ): ModelVersionRootFileNodesResponse = {
    val uid = user.getUid
    withTransaction(context)(ctx => fetchModelVersionRootFileNodes(ctx, mid, mvid, Some(uid)))
  }

  /** Anonymous half of the endpoint above. */
  @GET
  @PermitAll
  @Path("/{mid}/publicVersion/{mvid}/rootFileNodes")
  def retrievePublicModelVersionRootFileNodes(
      @PathParam("mid") mid: Integer,
      @PathParam("mvid") mvid: Integer
  ): ModelVersionRootFileNodesResponse = {
    withTransaction(context)(ctx => fetchModelVersionRootFileNodes(ctx, mid, mvid, None))
  }

  // ===========================================================================
  // File upload (one-shot + session-based multipart)
  // ===========================================================================

  @POST
  @RolesAllowed(Array("REGULAR", "ADMIN"))
  @Path("/{mid}/upload")
  @Consumes(Array(MediaType.APPLICATION_OCTET_STREAM))
  def uploadOneFileToModel(
      @PathParam("mid") mid: Integer,
      @QueryParam("filePath") encodedFilePath: String,
      @QueryParam("message") message: String,
      fileStream: InputStream,
      @Context headers: HttpHeaders,
      @Auth user: SessionUser
  ): Response = {
    ResourceUploadService.uploadOneFile(
      ResourceStorage.Model,
      mid,
      encodedFilePath,
      fileStream,
      headers,
      user.getUid
    )
  }

  @DELETE
  @RolesAllowed(Array("REGULAR", "ADMIN"))
  @Path("/{mid}/file")
  @Consumes(Array(MediaType.APPLICATION_JSON))
  def deleteModelFile(
      @PathParam("mid") mid: Integer,
      @QueryParam("filePath") encodedFilePath: String,
      @Auth user: SessionUser
  ): Response = {
    ResourceUploadService.deleteStagedFile(
      ResourceStorage.Model,
      mid,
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
      @QueryParam("modelName") modelName: String,
      @QueryParam("filePath") filePath: String,
      @QueryParam("fileSizeBytes") fileSizeBytes: Optional[java.lang.Long],
      @QueryParam("partSizeBytes") partSizeBytes: Optional[java.lang.Long],
      @QueryParam("restart") restart: Optional[java.lang.Boolean],
      @Auth user: SessionUser
  ): Response = {
    val uid = user.getUid

    // Validated before the getModelBy round-trip.
    val operation = ResourceUploadService.multipartOperationOrThrow(operationType)

    val model = getModelBy(ownerEmail, modelName)

    operation match {
      case "list" => listMultipartUploads(model.mid, uid)
      case "init" =>
        initMultipartUpload(model.mid, filePath, fileSizeBytes, partSizeBytes, restart, uid)
      case "finish" => finishMultipartUpload(model.mid, filePath, uid)
      case _        => abortMultipartUpload(model.mid, filePath, uid)
    }
  }

  @POST
  @RolesAllowed(Array("REGULAR", "ADMIN"))
  @Consumes(Array(MediaType.APPLICATION_OCTET_STREAM))
  @Path("/multipart-upload/part")
  def uploadPart(
      @QueryParam("ownerEmail") modelOwnerEmail: String,
      @QueryParam("modelName") modelName: String,
      @QueryParam("filePath") encodedFilePath: String,
      @QueryParam("partNumber") partNumber: Int,
      partStream: InputStream,
      @Context headers: HttpHeaders,
      @Auth user: SessionUser
  ): Response = {
    val model = getModelBy(modelOwnerEmail, modelName)
    ResourceUploadService.uploadPart(
      ResourceStorage.Model,
      model.mid,
      user.getUid,
      encodedFilePath,
      partNumber,
      partStream,
      headers
    )
  }

  // ===========================================================================
  // Cover image
  // ===========================================================================

  /** Points the model card at a committed image inside the model, "<version>/<file>". */
  @POST
  @RolesAllowed(Array("REGULAR", "ADMIN"))
  @Path("/{mid}/update/cover")
  @Consumes(Array(MediaType.APPLICATION_JSON))
  def updateModelCoverImage(
      @PathParam("mid") mid: Integer,
      request: CoverImageRequest,
      @Auth sessionUser: SessionUser
  ): Response = {
    withTransaction(context) { ctx =>
      val model = getModelByID(ctx, mid)
      if (Models.levelOf(ctx, mid, sessionUser.getUid) < AccessLevel.Write) {
        throw new ForbiddenException(ERR_USER_HAS_NO_ACCESS_TO_MODEL_MESSAGE)
      }

      val normalized =
        CoverImageUtils.validatePathOrThrow(request.coverImage, CoverImageUtils.MAX_PATH_LENGTH)

      val document = CoverImageUtils.openCoverOrBadRequest(
        ResourceType.Model,
        Models.ownerEmailOf(ctx, mid),
        model.name,
        normalized
      )
      CoverImageUtils.requireWithinSizeLimit(CoverImageUtils.fileSizeOf(document, normalized))

      ctx.update(MODEL).set(MODEL.COVER_IMAGE, normalized).where(MODEL.MID.eq(mid)).execute()
      Response.ok(Map("coverImage" -> normalized)).build()
    }
  }

  /** 307 redirect to the cover's presigned S3 URL. */
  @GET
  @PermitAll
  @Path("/{mid}/cover")
  def getModelCover(
      @PathParam("mid") mid: Integer,
      @Auth sessionUser: Optional[SessionUser]
  ): Response = {
    withTransaction(context) { ctx =>
      val model = requireCoverReadAccess(ctx, mid, sessionUser)
      val coverImage = Option(model.coverImage).getOrElse(
        throw new NotFoundException("No cover image")
      )

      val document = CoverImageUtils
        .openCover(ResourceType.Model, Models.ownerEmailOf(ctx, mid), model.name, coverImage)
        .getOrElse(throw new NotFoundException("No cover image"))

      Response
        .temporaryRedirect(new URI(CoverImageUtils.presignedUrl(document, coverImage)))
        .build()
    }
  }

  /**
    * Presigned cover URL as JSON. Needed for private models because `<img src>`
    * cannot attach the Authorization header that GET /{mid}/cover requires.
    */
  @GET
  @PermitAll
  @Path("/{mid}/cover-url")
  @Produces(Array(MediaType.APPLICATION_JSON))
  def getModelCoverUrl(
      @PathParam("mid") mid: Integer,
      @Auth sessionUser: Optional[SessionUser]
  ): Response = {
    withTransaction(context) { ctx =>
      val model = requireCoverReadAccess(ctx, mid, sessionUser)

      Option(model.coverImage) match {
        case None => Response.ok(Map("url" -> null)).build()
        case Some(coverImage) =>
          val url = CoverImageUtils
            .openCover(ResourceType.Model, Models.ownerEmailOf(ctx, mid), model.name, coverImage)
            .map(CoverImageUtils.presignedUrl(_, coverImage))
          Response.ok(Map("url" -> url.orNull)).build()
      }
    }
  }

  // ===========================================================================
  // Private helpers
  // ===========================================================================

  /** A cover is readable by whoever may read the model, signed in or not. */
  private def requireCoverReadAccess(
      ctx: DSLContext,
      mid: Integer,
      sessionUser: Optional[SessionUser]
  ): ModelEntry =
    readableModel(ctx, mid, sessionUser.toScala.map(_.getUid))._1

  private def fetchModelVersions(ctx: DSLContext, mid: Integer): List[ModelVersion] = {
    ctx
      .selectFrom(MODEL_VERSION)
      .where(MODEL_VERSION.MID.eq(mid))
      .orderBy(MODEL_VERSION.CREATION_TIME.desc())
      .fetchInto(classOf[ModelVersion])
      .asScala
      .toList
  }

  /**
    * Builds the file-tree children of a single model version, drilling into the
    * owner/model/version nesting produced by LakeFSFileNode.
    */
  private def versionRootFileNodes(
      ctx: DSLContext,
      mid: Integer,
      modelVersion: ModelVersion
  ): List[LakeFSFileNode] = {
    val model = getModelByID(ctx, mid)
    ResourceUploadService
      .versionRootFileNodes(
        ResourceType.Model,
        Models.ownerEmailOf(ctx, mid),
        model.name,
        modelVersion.getName,
        model.repositoryName,
        modelVersion.getVersionHash
      )
      ._1
  }

  private def fetchModelVersionRootFileNodes(
      ctx: DSLContext,
      mid: Integer,
      mvid: Integer,
      uid: Option[Integer]
  ): ModelVersionRootFileNodesResponse = {
    val model = getDashboardModel(ctx, mid, uid)
    val modelVersion = getModelVersionByID(ctx, mid, mvid)
    val (nodes, size) = ResourceUploadService.versionRootFileNodes(
      ResourceType.Model,
      model.ownerEmail,
      model.model.name,
      modelVersion.getName,
      model.model.repositoryName,
      modelVersion.getVersionHash
    )
    ModelVersionRootFileNodesResponse(nodes, size)
  }

  private def getModelBy(ownerEmail: String, modelName: String): ModelEntry =
    Models
      .find(context, ownerEmail, modelName)
      .getOrElse(throw new BadRequestException("Model not found"))

}
