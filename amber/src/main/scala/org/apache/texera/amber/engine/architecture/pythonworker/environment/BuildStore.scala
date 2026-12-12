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

package org.apache.texera.amber.engine.architecture.pythonworker.environment

import org.apache.texera.amber.core.workflow.EnvironmentBuildManifest
import org.apache.texera.common.config.EnvironmentsConfig
import org.apache.texera.service.util.S3StorageClient
import software.amazon.awssdk.services.s3.model.NoSuchKeyException

import java.io.InputStream
import java.nio.charset.StandardCharsets
import scala.util.Using

/** The bucket of builds, as a computing unit reads it. A seam, so a spec reads no bucket. */
trait BuildStore {

  /**
    * What came of build `key`, as the manager wrote it beside the build's archive.
    *
    * @return None while the build is being made
    */
  def manifest(key: String): Option[EnvironmentBuildManifest]

  /**
    * The archive of build `key`.
    *
    * @throws NoSuchElementException if the bucket holds none
    */
  def archive(key: String): InputStream
}

/**
  * The bucket of builds in the object store, read with this unit's own user, which may read it
  * and nothing more. It may list it too, so a key that is not there is answered as not there.
  */
final class S3BuildStore(bucket: String) extends BuildStore {

  override def manifest(key: String): Option[EnvironmentBuildManifest] = {
    val text =
      try Using.resource(
        S3StorageClient.downloadObject(bucket, EnvironmentsConfig.manifestKey(key))
      ) { stream =>
        Some(new String(stream.readAllBytes(), StandardCharsets.UTF_8))
      } catch { case _: NoSuchKeyException => None }
    text.map(
      EnvironmentBuildManifest
        .fromJson(_)
        .fold(
          problem =>
            throw new IllegalStateException(s"What came of build $key cannot be read: $problem"),
          identity
        )
    )
  }

  override def archive(key: String): InputStream =
    try S3StorageClient.downloadObject(bucket, EnvironmentsConfig.archiveKey(key))
    catch {
      case _: NoSuchKeyException =>
        throw new NoSuchElementException(s"The bucket of builds holds no archive of build $key.")
    }
}
