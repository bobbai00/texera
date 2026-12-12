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
  private val digest = "a" * 64

  private def refused(make: => Any): String =
    intercept[IllegalArgumentException](make).getMessage

  "EnvironmentBuild" should "hold a made build's digest and size, and none for one being made" in {
    val made = EnvironmentBuild(defaultKey, Some(digest), Some(61234567L))
    assert(made.sha256.contains(digest) && made.bytes.contains(61234567L))
    val beingMade = EnvironmentBuild(nlpKey, None, None)
    assert(beingMade.sha256.isEmpty && beingMade.bytes.isEmpty)
  }

  it should "refuse a key or a digest that is not 64 lowercase hex digits" in {
    // A key names a directory on every unit: nothing in it may climb out of the root.
    Seq("", "../" + "a" * 61, "A" * 64, "a" * 63, "a" * 65, null).foreach { key =>
      assert(refused(EnvironmentBuild(key, None, None)).contains("64 lowercase hex digits"))
    }
    assert(
      refused(EnvironmentBuild(defaultKey, Some("F" * 64), Some(1L)))
        .contains("SHA-256 of build")
    )
  }

  it should "hold a digest and a size together, or neither, and no negative size" in {
    assert(refused(EnvironmentBuild(defaultKey, Some(digest), None)).contains("or neither"))
    assert(refused(EnvironmentBuild(defaultKey, None, Some(5L))).contains("or neither"))
    assert(refused(EnvironmentBuild(defaultKey, Some(digest), Some(-1L))).contains("negative"))
  }

  "BoundEnvironment" should "run the version's own build, with Default's last" in {
    val environment = BoundEnvironment(
      "nlp",
      rid = 12,
      version = 3,
      Seq(
        EnvironmentBuild(nlpKey, None, None),
        EnvironmentBuild(defaultKey, Some(digest), Some(9L))
      )
    )
    assert(environment.top.key == nlpKey)
    assert(environment.title == "nlp, version 3")
  }

  it should "refuse a blank name, an id or version that is not positive, and no or doubled builds" in {
    val build = EnvironmentBuild(defaultKey, None, None)
    assert(refused(BoundEnvironment(" ", 1, 1, Seq(build))).contains("needs a name"))
    assert(refused(BoundEnvironment("nlp", 0, 1, Seq(build))).contains("no id 0"))
    assert(refused(BoundEnvironment("nlp", 1, 0, Seq(build))).contains("no version 0"))
    assert(refused(BoundEnvironment("nlp", 1, 1, Nil)).contains("no build"))
    assert(refused(BoundEnvironment("nlp", 1, 1, Seq(build, build))).contains("a build twice"))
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
      BoundEnvironment("Plotting", 3, 2, Seq(EnvironmentBuild(defaultKey, None, None)))
    val requested = Requested(required = Some("plotting"))
    assert(Bound(environment, requested).requested == requested)
    assert(Bound(environment).requested == Default)
  }
}
