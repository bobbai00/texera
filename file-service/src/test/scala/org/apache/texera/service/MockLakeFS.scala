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

import com.dimafeng.testcontainers._
import org.apache.texera.amber.core.storage.util.VersionedFileStorageClient
import org.apache.texera.common.config.StorageConfig
import org.apache.texera.service.util.{RustFSContainer, S3StorageClient}
import org.scalatest.{BeforeAndAfterAll, Suite}
import org.testcontainers.containers.Network
import org.testcontainers.containers.wait.strategy.Wait
import org.testcontainers.images.builder.Transferable
import org.testcontainers.utility.DockerImageName

import java.io.{ByteArrayInputStream, InputStream}
import java.nio.file.{Files, Path, Paths}
import java.util.Comparator
import scala.util.Using

/**
  * Trait to spin up a LakeFS + RustFS + Postgres stack using Testcontainers,
  * similar to how MockTexeraDB uses EmbeddedPostgres.
  */
trait MockLakeFS extends ForAllTestContainer with BeforeAndAfterAll { self: Suite =>
  // network for containers to communicate
  val network: Network = Network.newNetwork()

  // Postgres for LakeFS metadata
  val postgres: PostgreSQLContainer = PostgreSQLContainer
    .Def(
      dockerImageName = DockerImageName.parse("postgres:15"),
      databaseName = "texera_lakefs",
      username = "texera_lakefs_admin",
      password = "password"
    )
    .createContainer()
  postgres.container.withNetwork(network)

  // LakeFS bakes the pre-signed endpoint into its env before containers start,
  // so the object store cannot use a dynamically mapped host port: presigned URLs
  // must be reachable from the host at an address known ahead of time. Reserve a
  // free host port and pin the S3 port to it.
  val objectStoreHostPort: Int = {
    val socket = new java.net.ServerSocket(0)
    try socket.getLocalPort
    finally socket.close()
  }

  // RustFS for object storage
  val objectStore: GenericContainer = RustFSContainer()
  objectStore.container.withNetwork(network)
  objectStore.container.withCreateContainerCmdModifier { cmd =>
    import com.github.dockerjava.api.model.{ExposedPort, PortBinding, Ports}
    // RustFSContainer exposes only the S3 port, so pinning it is the whole
    // binding set; the console is not started.
    cmd.getHostConfig.withPortBindings(
      new PortBinding(
        Ports.Binding.bindPort(objectStoreHostPort),
        ExposedPort.tcp(RustFSContainer.Port)
      )
    )
  }

  // LakeFS
  val lakefsDatabaseURL: String =
    s"postgresql://${postgres.username}:${postgres.password}" +
      s"@${postgres.container.getNetworkAliases.get(0)}:5432/${postgres.databaseName}" +
      s"?sslmode=disable"

  val lakefsUsername = "texera-admin"

  // These are the API credentials created/used during setup.
  // In lakeFS, the access key + secret key are used as basic-auth username/password for the API.
  val lakefsAccessKeyID = "AKIAIOSFOLKFSSAMPLES"
  val lakefsSecretAccessKey = "wJalrXUtnFEMI/K7MDENG/bPxRfiCYEXAMPLEKEY"

  val lakefs = GenericContainer(
    dockerImage = "treeverse/lakefs:1.80",
    exposedPorts = Seq(8000),
    env = Map(
      "LAKEFS_BLOCKSTORE_TYPE" -> "s3",
      "LAKEFS_BLOCKSTORE_S3_FORCE_PATH_STYLE" -> "true",
      "LAKEFS_BLOCKSTORE_S3_ENDPOINT" -> s"http://${objectStore.container.getNetworkAliases
        .get(0)}:${RustFSContainer.Port}",
      "LAKEFS_BLOCKSTORE_S3_PRE_SIGNED_ENDPOINT" -> s"http://localhost:$objectStoreHostPort",
      "LAKEFS_BLOCKSTORE_S3_CREDENTIALS_ACCESS_KEY_ID" -> RustFSContainer.DefaultUser,
      "LAKEFS_BLOCKSTORE_S3_CREDENTIALS_SECRET_ACCESS_KEY" -> RustFSContainer.DefaultPassword,
      "LAKEFS_AUTH_ENCRYPT_SECRET_KEY" -> "random_string_for_lakefs",
      "LAKEFS_LOGGING_LEVEL" -> "INFO",
      "LAKEFS_STATS_ENABLED" -> "1",
      "LAKEFS_DATABASE_TYPE" -> "postgres",
      "LAKEFS_DATABASE_POSTGRES_CONNECTION_STRING" -> lakefsDatabaseURL,
      "LAKEFS_INSTALLATION_USER_NAME" -> lakefsUsername,
      "LAKEFS_INSTALLATION_ACCESS_KEY_ID" -> lakefsAccessKeyID,
      "LAKEFS_INSTALLATION_SECRET_ACCESS_KEY" -> lakefsSecretAccessKey
    )
  )
  lakefs.container.withNetwork(network)

  /**
    * Whether this suite needs an Oxen server too. Oxen publishes no image to a registry, so the
    * image is built first: `docker build -t texera/oxen-server:0.72.1 file-service/src/test/resources/oxen`.
    */
  protected def withOxen: Boolean = StorageConfig.versionedFileStorageType == "oxen"

  /** Whether this suite needs DVC, for which STORAGE_DVC_EXECUTABLE names the command. */
  protected def withDvc: Boolean = StorageConfig.versionedFileStorageType == "dvc"

  /** Built once the object store has started, because it needs that container's IP address. */
  lazy val oxen: GenericContainer = {
    // Oxen checks its bucket when it starts
    StorageConfig.s3Endpoint = objectStoreEndpoint
    S3StorageClient.createBucketIfNotExist(StorageConfig.oxenBucketName)
    val objectStoreAddress = objectStore.container.getContainerInfo.getNetworkSettings.getNetworks
      .values()
      .iterator()
      .next()
      .getIpAddress
    val container = GenericContainer(
      dockerImage = "texera/oxen-server:0.72.1",
      exposedPorts = Seq(3001),
      env = Map(
        // Oxen has no setting for path-style S3 addresses. Its S3 client uses them on its own for
        // an endpoint that is an IP address, and for a host name puts the bucket in the host.
        "AWS_ENDPOINT_URL" -> s"http://$objectStoreAddress:${RustFSContainer.Port}",
        "AWS_ACCESS_KEY_ID" -> RustFSContainer.DefaultUser,
        "AWS_SECRET_ACCESS_KEY" -> RustFSContainer.DefaultPassword,
        "AWS_REGION" -> RustFSContainer.DefaultRegion
      ),
      waitStrategy = Wait.forHttp("/api/health").forPort(3001).forStatusCode(200)
    )
    container.container.withNetwork(network)
    container.container.withCopyToContainer(
      Transferable.of(
        s"""[storage]
           |backends = ["s3"]
           |s3_bucket = "${StorageConfig.oxenBucketName}"
           |s3_region = "${RustFSContainer.DefaultRegion}"
           |""".stripMargin
      ),
      "/etc/oxen/server.toml"
    )
    container
  }

  override val container: MultipleContainers =
    if (withOxen) MultipleContainers(postgres, objectStore, lakefs, oxen)
    else MultipleContainers(postgres, objectStore, lakefs)

  def lakefsBaseUrl: String = s"http://${lakefs.host}:${lakefs.mappedPort(8000)}"
  def objectStoreEndpoint: String =
    s"http://${objectStore.host}:${objectStore.mappedPort(RustFSContainer.Port)}"
  def lakefsApiBasePath: String = s"$lakefsBaseUrl/api/v1"

  override def afterStart(): Unit = {
    super.afterStart()

    // setup LakeFS (idempotent-ish, but will fail if it truly cannot run)
    val lakefsSetupResult = lakefs.container.execInContainer(
      "lakefs",
      "setup",
      "--user-name",
      lakefsUsername,
      "--access-key-id",
      lakefsAccessKeyID,
      "--secret-access-key",
      lakefsSecretAccessKey
    )
    if (lakefsSetupResult.getExitCode != 0) {
      throw new RuntimeException(s"Failed to setup LakeFS: ${lakefsSetupResult.getStderr}")
    }

    // replace storage endpoints in StorageConfig
    StorageConfig.s3Endpoint = objectStoreEndpoint
    StorageConfig.lakefsEndpoint = lakefsApiBasePath

    // create the buckets of both versioned file storages, so either one can be selected
    S3StorageClient.createBucketIfNotExist(StorageConfig.lakefsBucketName)
    S3StorageClient.createBucketIfNotExist(StorageConfig.s3VersionedFilesBucket)
    if (withOxen) StorageConfig.oxenEndpoint = s"http://${oxen.host}:${oxen.mappedPort(3001)}"
    if (withDvc) {
      S3StorageClient.createBucketIfNotExist(StorageConfig.dvcBucketName)
      StorageConfig.dvcRepositoriesPath = Files.createTempDirectory("dvc-repositories-").toString
    }
  }

  override def beforeStop(): Unit = {
    if (withDvc)
      Using.resource(Files.walk(Paths.get(StorageConfig.dvcRepositoriesPath))) { paths =>
        paths.sorted(Comparator.reverseOrder[Path]()).forEach(Files.delete(_))
      }
    super.beforeStop()
  }

  /**
    * Stages `content` at `filePath` in `repoName` through the configured versioned file storage's
    * upload calls, in one part, so a spec can put files in place without the upload endpoints.
    */
  protected def writeFileToRepo(repoName: String, filePath: String, content: InputStream): Unit = {
    val bytes = content.readAllBytes()
    val storage = VersionedFileStorageClient.getInstance()
    val upload = storage.initiateMultipartUpload(repoName, filePath, 1)
    val etag = storage.uploadPart(
      upload.uploadId,
      upload.physicalAddress,
      1,
      new ByteArrayInputStream(bytes),
      bytes.length.toLong
    )
    storage.completeMultipartUpload(
      repoName,
      filePath,
      upload.uploadId,
      List(1 -> etag),
      upload.physicalAddress
    )
  }
}
