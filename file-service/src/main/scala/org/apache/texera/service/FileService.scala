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

import com.fasterxml.jackson.databind.module.SimpleModule
import com.fasterxml.jackson.module.scala.DefaultScalaModule
import com.typesafe.scalalogging.LazyLogging
import io.dropwizard.configuration.{EnvironmentVariableSubstitutor, SubstitutingSourceProvider}
import io.dropwizard.core.Application
import io.dropwizard.core.server.AbstractServerFactory
import io.dropwizard.core.setup.{Bootstrap, Environment}
import org.apache.texera.common.config.{FileSpaceConfig, StorageConfig}
import org.apache.texera.common.util.RetryUtil
import org.apache.texera.auth.{AuthFeatures, RequestLoggingFilter, RoleAnnotationEnforcer}
import org.apache.texera.dao.SqlServer
import org.apache.texera.resource.ServiceFileSpace
import org.apache.texera.service.`type`.FileNode
import org.apache.texera.service.`type`.serde.FileNodeSerializer
import org.apache.texera.service.resource.{
  ComputingUnitAttachmentResource,
  DatasetAccessResource,
  DatasetResource,
  HealthCheckResource,
  ModelAccessResource,
  ModelResource
}
import org.apache.texera.service.util.AttachmentSweepJob
import org.apache.texera.service.util.FileSpaceInstance
import org.apache.texera.service.util.S3StorageClient
import org.apache.texera.service.util.LargeBinaryManager
import org.apache.texera.service.util.StagedFileCleanupJob
import org.eclipse.jetty.server.session.SessionHandler
import org.glassfish.jersey.server.ServerProperties
import org.jooq.DSLContext
import java.nio.file.Path
import scala.jdk.CollectionConverters._

class FileService extends Application[FileServiceConfiguration] with LazyLogging {
  override def initialize(bootstrap: Bootstrap[FileServiceConfiguration]): Unit = {
    // enable environment variable substitution in YAML config
    bootstrap.setConfigurationSourceProvider(
      new SubstitutingSourceProvider(
        bootstrap.getConfigurationSourceProvider,
        new EnvironmentVariableSubstitutor(false)
      )
    )
    // Register Scala module to Dropwizard default object mapper
    bootstrap.getObjectMapper.registerModule(DefaultScalaModule)

    // register a new custom module just for FileNode serde/deserde
    val customSerializerModule = new SimpleModule("CustomSerializers")
    customSerializerModule.addSerializer(classOf[FileNode], new FileNodeSerializer())
    bootstrap.getObjectMapper.registerModule(customSerializerModule)
  }

  override def run(configuration: FileServiceConfiguration, environment: Environment): Unit = {
    // Bridge this service's logs to the OTel collector under its own service.name.
    org.apache.texera.observability.OtelInit.init("file-service")
    SqlServer.initConnection(
      StorageConfig.jdbcUrl,
      StorageConfig.jdbcUsername,
      StorageConfig.jdbcPassword,
      applicationName = "texera-file-service"
    )

    // The file space, where the files of datasets and of models are: this service writes it,
    // so it does not start on a folder that cannot hold it, or that goes with another database.
    openFileSpace(Path.of(FileSpaceConfig.root), SqlServer.getInstance().createDSLContext())

    // ensure the large-binary S3 bucket exists before any workflow execution attempts to use it
    awaitDependency("reach the large-binary bucket") {
      S3StorageClient.createBucketIfNotExist(LargeBinaryManager.DEFAULT_BUCKET)
    }

    registerRoutes(configuration, environment)

    // Route request logs through SLF4J, controlled by TEXERA_SERVICE_LOG_LEVEL
    RequestLoggingFilter.register(environment.getApplicationContext)

    // Periodically clean up uploaded but uncommitted (staged) files of datasets and of models
    registerStagedFileCleanup(
      environment,
      StorageConfig.cleanupEnabled,
      StorageConfig.cleanupRetentionHours,
      StorageConfig.cleanupIntervalMinutes
    )

    // Round after round, take from computing units what they may no longer read
    registerAttachmentSweep(environment)
  }

  /**
    * Registers what this service answers: its routes under /api, and who may call each.
    * Extracted from `run`, and free of any global config read, so that a spec serves the
    * routes as the service does.
    */
  private[service] def registerRoutes(
      configuration: FileServiceConfiguration,
      environment: Environment
  ): Unit = {
    // Serve backend at /api
    environment.jersey.setUrlPattern("/api/*")
    // A file is sent as it is stored: with its length, and a range of it is of its own bytes.
    // The server would compress it on the way for a client that takes that, and send neither.
    configuration.getServerFactory match {
      case server: AbstractServerFactory =>
        val gzip = server.getGzipFilterFactory
        val excluded = Option(gzip.getExcludedPaths).map(_.asScala.toSet).getOrElse(Set.empty)
        gzip.setExcludedPaths((excluded ++ FileService.FileRoutes).asJava)
      case other =>
        logger.warn(
          s"Files may be compressed on their way: ${other.getClass.getName} is not asked."
        )
    }
    // A redirect to a file of this service is sent as it is written, a path: the browser
    // follows it at the address it asked. Behind a gateway this service does not know that
    // address, and Jersey would put the service's own in front of the path.
    environment.jersey.property(
      ServerProperties.LOCATION_HEADER_RELATIVE_URI_RESOLUTION_DISABLED,
      java.lang.Boolean.TRUE
    )

    environment.jersey.register(classOf[SessionHandler])
    environment.servlets.setSessionHandler(new SessionHandler)

    environment.jersey.register(classOf[HealthCheckResource])

    AuthFeatures.register(environment)

    environment.jersey.register(classOf[DatasetResource])
    environment.jersey.register(classOf[DatasetAccessResource])
    environment.jersey.register(classOf[ModelResource])
    environment.jersey.register(classOf[ModelAccessResource])
    environment.jersey.register(classOf[ComputingUnitAttachmentResource])

    RoleAnnotationEnforcer.enforce(environment.jersey.getResourceConfig, "FileService")
  }

  /**
    * Opens the file space at `root` for this service, tied to its database
    * ([[ServiceFileSpace.open]]): what reads or writes a file of a dataset or of a model takes
    * it from [[FileSpaceInstance]]. Extracted from `run`, and free of any global config read,
    * so that a spec opens one in a folder of its own.
    *
    * @throws org.apache.texera.filespace.FileSpaceException if the folder is refused, with why
    */
  private[service] def openFileSpace(root: Path, ctx: DSLContext): Unit =
    FileSpaceInstance.replaceInstance(ServiceFileSpace.open(root, ctx))

  /**
    * Registers the sweep of what computing units were given of datasets and of models
    * ([[AttachmentSweepJob]]) on the application lifecycle. It is not a setting: what a user
    * may no longer read leaves the units by it.
    */
  private[service] def registerAttachmentSweep(environment: Environment): Unit =
    environment.lifecycle().manage(new AttachmentSweepJob())

  /**
    * Registers the periodic staged-file cleanup job on the application lifecycle when enabled.
    * Extracted from `run` (and kept free of any global config reads) so the conditional wiring
    * can be unit-tested with a standalone `Environment`.
    */
  private[service] def registerStagedFileCleanup(
      environment: Environment,
      enabled: Boolean,
      retentionHours: Int,
      intervalMinutes: Int
  ): Unit =
    if (enabled)
      environment
        .lifecycle()
        .manage(new StagedFileCleanupJob(retentionHours, intervalMinutes))

  /**
    * Waits for a startup dependency (a slow-to-start object store) via the shared backoff retry,
    * logging each retry under this service's logger. `description` is a verb phrase, e.g.
    * "reach the texera dataset bucket". `sleep` is injectable for tests.
    * Defaults: 6 attempts from 200ms (200, 400, 800, 1600, 3200), ~6s.
    */
  private[service] def awaitDependency(
      description: String,
      maxAttempts: Int = 6,
      initialDelayMillis: Long = 200L,
      sleep: Long => Unit = Thread.sleep
  )(operation: => Unit): Unit =
    RetryUtil.withBackoff(
      description,
      maxAttempts,
      initialDelayMillis,
      attempt => logger.warn(attempt.message),
      sleep
    )(operation)
}

object FileService {

  /** The routes that send a file of a dataset or of a model as it is stored. */
  val FileRoutes: Set[String] = Set("/api/dataset/download", "/api/model/download")

  def main(args: Array[String]): Unit = {
    // Set the configuration file's path
    val configFilePath = Path
      .of(sys.env.getOrElse("TEXERA_HOME", "."))
      .resolve("file-service")
      .resolve("src")
      .resolve("main")
      .resolve("resources")
      .resolve("file-service-web-config.yaml")
      .toAbsolutePath
      .toString

    // Start the Dropwizard application
    new FileService().run("server", configFilePath)
  }
}
