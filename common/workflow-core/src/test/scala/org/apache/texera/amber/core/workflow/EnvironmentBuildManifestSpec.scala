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

package org.apache.texera.amber.core.workflow

import org.apache.texera.amber.core.workflow.EnvironmentBuildManifest.{
  Failed,
  Made,
  fromJson,
  toJson
}
import org.scalatest.flatspec.AnyFlatSpec

class EnvironmentBuildManifestSpec extends AnyFlatSpec {

  private val digest = "0123456789abcdef" * 4

  "EnvironmentBuildManifest" should "read back what it writes of a made build and of a failed one" in {
    val made = Made(digest, 61234567L, "3.12.11", Seq("numpy==2.1.0", "pandas==2.2.3"))
    assert(fromJson(toJson(made)) == Right(made))
    val failed = Failed("No solution found: nosuchpackage was not found in the package registry.")
    assert(fromJson(toJson(failed)) == Right(failed))
  }

  it should "be kept beside the build's folder, by the build's own name" in {
    assert(
      EnvironmentBuildManifest.fileOf("1/3/gpu-x86_64-47459ad3b1d7") ==
        "1/3/gpu-x86_64-47459ad3b1d7.json"
    )
  }

  it should "say READY or FAILED, as a person reading the file would look for" in {
    assert(toJson(Failed("x")).contains("\"status\":\"FAILED\""))
    assert(toJson(Made(digest, 1L, "3.12.11", Nil)).contains("\"status\":\"READY\""))
  }

  it should "refuse what does not say what came of a build" in {
    Seq(
      "not json" -> "not a JSON object",
      "[]" -> "not a JSON object",
      """{"status":"BUILDING"}""" -> "neither READY nor FAILED",
      """{"status":"READY","sha256":"ab","bytes":1,"python":"3.12","packages":[]}""" -> "64 hex digits",
      s"""{"status":"READY","sha256":"$digest","bytes":-1,"python":"3.12","packages":[]}""" -> "not a size",
      s"""{"status":"READY","sha256":"$digest","bytes":1.5,"python":"3.12","packages":[]}""" -> "not a size",
      s"""{"status":"READY","sha256":"$digest","bytes":1,"python":"","packages":[]}""" -> "no Python",
      s"""{"status":"READY","sha256":"$digest","bytes":1,"python":"3.12","packages":[1]}""" -> "list of lines",
      """{"status":"FAILED"}""" -> "no error"
    ).foreach {
      case (text, why) =>
        val read = fromJson(text)
        assert(read.isLeft && read.left.exists(_.contains(why)), s"$text: $read")
    }
  }
}
