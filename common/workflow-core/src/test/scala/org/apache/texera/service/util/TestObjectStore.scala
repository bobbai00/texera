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

/**
  * The S3-compatible object store the test suites run against, with the port it serves S3 on.
  *
  * TEXERA_TEST_OBJECT_STORE picks it: `rustfs` (the default), the store Texera deploys, or
  * `seaweedfs`, to check that SeaweedFS can replace it; `seaweedfs-fsync` is SeaweedFS syncing
  * every write to disk before acknowledging it. All accept the same credentials.
  *
  * @param afterStart what a suite runs once the container has started, before it uses the store
  */
final case class TestObjectStore(
    name: String,
    container: GenericContainer,
    port: Int,
    afterStart: () => Unit = () => ()
)

object TestObjectStore {

  val EnvironmentVariable = "TEXERA_TEST_OBJECT_STORE"

  /**
    * The store TEXERA_TEST_OBJECT_STORE picks, not yet started.
    *
    * @param region the region clients sign with; RustFS must be configured with it
    */
  def configured(region: String = RustFSContainer.DefaultRegion): TestObjectStore =
    sys.env.getOrElse(EnvironmentVariable, "rustfs") match {
      case "rustfs" =>
        TestObjectStore("rustfs", RustFSContainer(region = region), RustFSContainer.Port)
      case "seaweedfs" =>
        TestObjectStore("seaweedfs", SeaweedFSContainer(), SeaweedFSContainer.Port)
      case "seaweedfs-fsync" =>
        val container = SeaweedFSContainer()
        TestObjectStore(
          "seaweedfs-fsync",
          container,
          SeaweedFSContainer.Port,
          () => SeaweedFSContainer.syncEveryWrite(container)
        )
      case other =>
        throw new IllegalArgumentException(
          s"$EnvironmentVariable is '$other'; it must be 'rustfs', 'seaweedfs' or 'seaweedfs-fsync'"
        )
    }
}
