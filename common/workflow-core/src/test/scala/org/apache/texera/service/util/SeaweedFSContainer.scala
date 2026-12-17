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

package org.apache.texera.service.util

import com.dimafeng.testcontainers.GenericContainer
import org.testcontainers.containers.wait.strategy.Wait

import java.time.Duration

/**
  * Factory for a SeaweedFS container that serves S3 where [[RustFSContainer]] does, to check that
  * SeaweedFS can replace RustFS. It runs `weed mini`, SeaweedFS's single-container mode (master,
  * volume server, filer and S3 gateway in one process), as a deployment would run one RustFS.
  *
  * The differences from RustFS that matter:
  *
  *   - credentials come from `AWS_ACCESS_KEY_ID` / `AWS_SECRET_ACCESS_KEY`;
  *   - readiness is `GET /healthz` on the S3 port;
  *   - the region is not part of the configuration: any region a client signs with is accepted;
  *   - a write is acknowledged before it reaches the disk, unless [[syncEveryWrite]] is applied.
  */
object SeaweedFSContainer {

  val ImageName: String = "chrislusf/seaweedfs:4.58"

  /** S3 API port inside the container. */
  val Port: Int = 8333

  def apply(
      userName: String = RustFSContainer.DefaultUser,
      password: String = RustFSContainer.DefaultPassword
  ): GenericContainer =
    GenericContainer(
      dockerImage = ImageName,
      exposedPorts = Seq(Port),
      env = Map("AWS_ACCESS_KEY_ID" -> userName, "AWS_SECRET_ACCESS_KEY" -> password),
      // otherwise the master reports cluster statistics to seaweedfs.com
      command = Seq("mini", "-dir=/data", "-master.telemetry=false"),
      waitStrategy = Wait
        .forHttp("/healthz")
        .forPort(Port)
        .forStatusCode(200)
        .withStartupTimeout(Duration.ofMinutes(2))
    )

  /** Makes the started `container` sync every write to a bucket to disk before acknowledging it. */
  def syncEveryWrite(container: GenericContainer): Unit = {
    val result = container.execInContainer(
      "sh",
      "-c",
      "echo 'fs.configure -locationPrefix=/buckets/ -fsync -apply' | weed shell"
    )
    if (result.getExitCode != 0 || "\"fsync\":\\s*true".r.findFirstIn(result.getStdout).isEmpty) {
      throw new IllegalStateException(
        s"SeaweedFS did not turn on fsync for its buckets: ${result.getStdout}${result.getStderr}"
      )
    }
  }
}
