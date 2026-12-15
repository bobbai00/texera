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

import org.apache.texera.amber.core.workflow.PythonEnvironmentRef.{Bound, Default, Requested}
import org.scalatest.flatspec.AnyFlatSpec

class PythonEnvironmentSpec extends AnyFlatSpec {

  private val defaultKey = "d" * 64
  private val nlpKey = "e" * 64
  private val defaultPlace = "1/1/cpu-x86_64-dddddddddddd"
  private val nlpPlace = "12/3/cpu-x86_64-eeeeeeeeeeee"

  private def refused(make: => Any): String =
    intercept[IllegalArgumentException](make).getMessage

  "EnvironmentBuild" should "hold a build's key and its place under the folder of environments" in {
    val build = EnvironmentBuild(nlpKey, nlpPlace)
    assert(build.key == nlpKey && build.place == nlpPlace)
    assert(EnvironmentBuild(defaultKey, "1/1/gpu-aarch64-dddddddddddd").place.startsWith("1/1/"))
  }

  it should "refuse a key that is not 64 lowercase hex digits" in {
    Seq("", "../" + "a" * 61, "A" * 64, "a" * 63, "a" * 65, null).foreach { key =>
      assert(refused(EnvironmentBuild(key, defaultPlace)).contains("64 lowercase hex digits"))
    }
  }

  it should "refuse a place that is not a build's, which a unit would run whatever is there" in {
    // A place is a path under a folder every unit has mounted: nothing in it may climb out.
    Seq(
      "",
      "../../etc",
      "1/1/../../../etc/cpu-x86_64-dddddddddddd",
      "/1/1/cpu-x86_64-dddddddddddd",
      "1/1/cpu-x86_64-dddddddddddd/venv",
      "1/1",
      "d" * 64,
      null
    ).foreach { place =>
      assert(refused(EnvironmentBuild(defaultKey, place)).contains("is at no place a build has"))
    }
  }

  it should "refuse a place that is another build's" in {
    assert(
      refused(EnvironmentBuild(defaultKey, nlpPlace)) ==
        s"Build $defaultKey is not the build at '$nlpPlace'."
    )
  }

  "BoundEnvironment" should "run the version's own build, with Default's last" in {
    val environment = BoundEnvironment(
      "nlp",
      rid = 12,
      version = 3,
      Seq(EnvironmentBuild(nlpKey, nlpPlace), EnvironmentBuild(defaultKey, defaultPlace))
    )
    assert(environment.top.key == nlpKey)
    assert(environment.top.place == nlpPlace)
    assert(environment.title == "nlp, version 3")
  }

  it should "refuse a blank name, an id or version that is not positive, and no or doubled builds" in {
    val build = EnvironmentBuild(defaultKey, defaultPlace)
    assert(refused(BoundEnvironment(" ", 1, 1, Seq(build))).contains("needs a name"))
    assert(refused(BoundEnvironment("nlp", 0, 1, Seq(build))).contains("no id 0"))
    assert(refused(BoundEnvironment("nlp", 1, 0, Seq(build))).contains("no version 0"))
    assert(refused(BoundEnvironment("nlp", 1, 1, Nil)).contains("no build"))
    assert(refused(BoundEnvironment("nlp", 1, 1, Seq(build, build))).contains("a build twice"))
    // Two keys that start alike, at one place: one folder would be run as two builds.
    val alike = EnvironmentBuild("d" * 12 + "0" * 52, defaultPlace)
    assert(refused(BoundEnvironment("nlp", 1, 1, Seq(build, alike))).contains("a build twice"))
  }

  "Requested" should "ask for Default when it names neither a picked environment nor a needed one" in {
    assert(Default == Requested(None, None))
    assert(Requested(picked = Some(7), required = Some("hugging-face")).picked.contains(7))
  }

  it should "refuse an id that is not positive and a key that is not one of a built-in" in {
    assert(refused(Requested(picked = Some(0))).contains("No environment has the id 0"))
    Seq("Plotting", "scikit_learn", "-reddit", "a--b", "../default", "").foreach { key =>
      assert(refused(Requested(required = Some(key))).contains("comes with Texera"), key)
    }
  }

  "Bound" should "keep what the operator asked for, so a change while paused cannot ask for another" in {
    val environment =
      BoundEnvironment("Plotting", 3, 2, Seq(EnvironmentBuild(defaultKey, defaultPlace)))
    val requested = Requested(required = Some("plotting"))
    assert(Bound(environment, requested).requested == requested)
    assert(Bound(environment).requested == Default)
  }
}
