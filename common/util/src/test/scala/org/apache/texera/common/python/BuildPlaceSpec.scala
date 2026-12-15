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

package org.apache.texera.common.python

import org.scalatest.flatspec.AnyFlatSpec
import org.scalatest.matchers.should.Matchers

class BuildPlaceSpec extends AnyFlatSpec with Matchers {

  private val Default = "0d5296eb4f9a0ad9b63ffb7b08b185e828b006784953bf49643b38b30d2d03cd"
  private val OnGpu = "47459ad3b1d73956074cb2e3bdd6111141b18d6cc3283391656f76a3c3d14643"

  private def refused(place: => String): String =
    intercept[IllegalArgumentException](place).getMessage

  "A build's place" should "be under its environment and its version, by what it is built for" in {
    BuildPlace.of(1, 1, "cpu", "x86_64", Default) shouldBe "1/1/cpu-x86_64-0d5296eb4f9a"
    BuildPlace.of(42, 7, "gpu", "aarch64", OnGpu) shouldBe "42/7/gpu-aarch64-47459ad3b1d7"
  }

  it should "take the hardware as the catalog spells it" in {
    BuildPlace.of(1, 1, "CPU", "x86_64", Default) shouldBe "1/1/cpu-x86_64-0d5296eb4f9a"
    BuildPlace.of(1, 1, "GPU", "x86_64", OnGpu) shouldBe "1/1/gpu-x86_64-47459ad3b1d7"
  }

  it should "differ for two builds of one version" in {
    val places = Seq(
      BuildPlace.of(1, 1, "cpu", "x86_64", Default),
      BuildPlace.of(1, 1, "gpu", "x86_64", OnGpu),
      BuildPlace.of(1, 1, "cpu", "aarch64", Default),
      // The same version for a later release of Texera's Python runtime: another key.
      BuildPlace.of(1, 1, "cpu", "x86_64", OnGpu)
    )

    places.distinct shouldBe places
  }

  it should "never be shared by two versions, or by two environments" in {
    val one = BuildPlace.of(1, 1, "cpu", "x86_64", Default)

    BuildPlace.of(1, 2, "cpu", "x86_64", Default) should not be one
    BuildPlace.of(2, 1, "cpu", "x86_64", Default) should not be one
    // Each part is whole: version 12 of environment 1 is not version 2 of environment 11.
    BuildPlace.of(1, 12, "cpu", "x86_64", Default) should not be
      BuildPlace.of(11, 2, "cpu", "x86_64", Default)
  }

  it should "be a place, as a plan is checked for" in {
    BuildPlace.isOne(BuildPlace.of(1, 1, "cpu", "x86_64", Default)) shouldBe true
    BuildPlace.isOne(BuildPlace.of(2147483647, 2147483647, "gpu", "aarch64", OnGpu)) shouldBe true
  }

  it should "refuse an environment or a version that has no such number" in {
    refused(BuildPlace.of(0, 1, "cpu", "x86_64", Default)) shouldBe "No environment has the id 0."
    refused(BuildPlace.of(1, 0, "cpu", "x86_64", Default)) shouldBe
      "No version of an environment has the number 0."
    refused(BuildPlace.of(1, -3, "cpu", "x86_64", Default)) shouldBe
      "No version of an environment has the number -3."
  }

  it should "refuse hardware, a processor or a key that no build has" in {
    refused(BuildPlace.of(1, 1, "tpu", "x86_64", Default)) shouldBe
      "A build is for cpu or gpu, not 'tpu'."
    refused(BuildPlace.of(1, 1, "cpu", "amd64", Default)) shouldBe
      "A build is for x86_64 or aarch64, not 'amd64'."
    refused(BuildPlace.of(1, 1, "cpu", "x86_64", "0d5296eb4f9a")) shouldBe
      "The key of a build is 64 lowercase hex digits, not '0d5296eb4f9a'."
    refused(BuildPlace.of(1, 1, "cpu", "x86_64", Default.toUpperCase)) should startWith(
      "The key of a build is 64 lowercase hex digits"
    )
    refused(BuildPlace.of(1, 1, null, "x86_64", Default)) shouldBe
      "A build is for cpu or gpu, not 'null'."
  }

  "What is not a build's place" should "be told from one" in {
    for (
      not <- Seq(
        "",
        "1/1",
        "1/1/cpu-x86_64-0d5296eb4f9",
        "1/1/cpu-x86_64-0d5296eb4f9a0",
        "1/1/CPU-x86_64-0d5296eb4f9a",
        "1/1/cpu-x86_64-0D5296EB4F9A",
        "1/1/tpu-x86_64-0d5296eb4f9a",
        "01/1/cpu-x86_64-0d5296eb4f9a",
        "0/1/cpu-x86_64-0d5296eb4f9a",
        "1/-1/cpu-x86_64-0d5296eb4f9a",
        "/1/1/cpu-x86_64-0d5296eb4f9a",
        "1/1/cpu-x86_64-0d5296eb4f9a/",
        "1/1/cpu-x86_64-0d5296eb4f9a/venv",
        "../1/cpu-x86_64-0d5296eb4f9a",
        "1/../cpu-x86_64-0d5296eb4f9a",
        "1/1/../../etc",
        "1//cpu-x86_64-0d5296eb4f9a",
        "1/1/cpu-x86_64-0d5296eb4f9a\n",
        "99999999999/1/cpu-x86_64-0d5296eb4f9a",
        null
      )
    ) withClue(s"'$not'") {
      BuildPlace.isOne(not) shouldBe false
    }
  }

  "The parts of a build's place" should "be its version's folder and its own name" in {
    BuildPlace.folderOf("1/3/gpu-x86_64-47459ad3b1d7") shouldBe "gpu-x86_64-47459ad3b1d7"
    BuildPlace.versionOf("1/3/gpu-x86_64-47459ad3b1d7") shouldBe "1/3"
  }

  it should "be asked of a place only" in {
    an[IllegalArgumentException] should be thrownBy BuildPlace.folderOf("1/1/../../etc")
    an[IllegalArgumentException] should be thrownBy BuildPlace.versionOf("venv")
  }
}
