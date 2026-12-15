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

import jakarta.ws.rs.BadRequestException
import org.scalatest.flatspec.AnyFlatSpec
import org.scalatest.matchers.should.Matchers

// Focused unit tests for ResourceNaming's pure validators: validateAndNormalizeFilePathOrThrow,
// which guards every upload/lookup path, and validateVersionDescription. These call the helpers
// directly and avoid the heavy DatasetResourceSpec integration harness (a database and a
// file space).
class ResourceNamingSpec extends AnyFlatSpec with Matchers {

  "validateAndNormalizeFilePathOrThrow" should "reject a null path" in {
    val ex = intercept[BadRequestException] {
      ResourceNaming.validateAndNormalizeFilePathOrThrow(null)
    }
    ex.getMessage shouldBe "Path cannot be empty"
  }

  it should "reject an empty path" in {
    val ex = intercept[BadRequestException] {
      ResourceNaming.validateAndNormalizeFilePathOrThrow("")
    }
    ex.getMessage shouldBe "Path cannot be empty"
  }

  it should "reject a whitespace-only path" in {
    val ex = intercept[BadRequestException] {
      ResourceNaming.validateAndNormalizeFilePathOrThrow("   ")
    }
    ex.getMessage shouldBe "Path cannot be empty"
  }

  it should "reject a path that normalizes to null (escapes above root)" in {
    // FilenameUtils.normalize returns null when the path traverses above the
    // root, e.g. a leading "../".
    val ex = intercept[BadRequestException] {
      ResourceNaming.validateAndNormalizeFilePathOrThrow("../secret.txt")
    }
    ex.getMessage shouldBe "Invalid path"
  }

  it should "reject an absolute path" in {
    val ex = intercept[BadRequestException] {
      ResourceNaming.validateAndNormalizeFilePathOrThrow("/etc/passwd")
    }
    ex.getMessage shouldBe "Absolute paths not allowed"
  }

  it should "return a normalized relative path unchanged when already clean" in {
    ResourceNaming.validateAndNormalizeFilePathOrThrow(
      "california/irvine/tw1.csv"
    ) shouldBe "california/irvine/tw1.csv"
  }

  it should "collapse interior '.' and '..' segments in a relative path" in {
    ResourceNaming.validateAndNormalizeFilePathOrThrow(
      "a/./b/../c.csv"
    ) shouldBe "a/c.csv"
  }

  it should "reject a path that ends in a slash: it names a folder, and no file" in {
    Seq("folder/", "a/b/", "a//b.csv/").foreach { path =>
      withClue(s"'$path': ") {
        intercept[BadRequestException] {
          ResourceNaming.validateAndNormalizeFilePathOrThrow(path)
        }.getMessage shouldBe "Invalid path"
      }
    }
  }

  it should "reject a path that holds a character no file name has" in {
    val ex = intercept[BadRequestException] {
      ResourceNaming.validateAndNormalizeFilePathOrThrow(s"a/${0.toChar}b.bin")
    }
    ex.getMessage shouldBe "Invalid path"
  }

  it should "accept a name of 255 bytes, and reject one of 256" in {
    ResourceNaming.validateAndNormalizeFilePathOrThrow("x" * 255) shouldBe "x" * 255
    ResourceNaming.validateAndNormalizeFilePathOrThrow(s"folder/${"x" * 255}") shouldBe
      s"folder/${"x" * 255}"

    Seq("x" * 256, s"${"x" * 256}/file.csv", s"folder/${"x" * 256}").foreach { path =>
      intercept[BadRequestException] {
        ResourceNaming.validateAndNormalizeFilePathOrThrow(path)
      }.getMessage should include("at most 255 bytes long")
    }
  }

  it should "count a name in bytes of UTF-8, as a filesystem does, and not in characters" in {
    // Each of these letters is two bytes long.
    val twoBytes = new String(Character.toChars(0xe9))
    val at = twoBytes * 127 + "a"
    at.getBytes("UTF-8").length shouldBe 255
    ResourceNaming.validateAndNormalizeFilePathOrThrow(at) shouldBe at

    val over = twoBytes * 128
    over.length shouldBe 128
    intercept[BadRequestException] {
      ResourceNaming.validateAndNormalizeFilePathOrThrow(over)
    }.getMessage should include("at most 255 bytes long")
  }

  it should "accept a path of 1024 bytes, and reject one of 1025" in {
    val at = Seq("a" * 255, "b" * 255, "c" * 255, "d" * 254, "e").mkString("/")
    at.length shouldBe 1024
    ResourceNaming.validateAndNormalizeFilePathOrThrow(at) shouldBe at

    val over = Seq("a" * 255, "b" * 255, "c" * 255, "d" * 255, "e").mkString("/")
    over.length shouldBe 1025
    intercept[BadRequestException] {
      ResourceNaming.validateAndNormalizeFilePathOrThrow(over)
    }.getMessage should include("at most 1024 bytes long")
  }

  "validateVersionDescription" should "reject a description containing a slash anywhere" in {
    Seq("/", "2024/01 snapshot", "/leading", "trailing/", "a//b").foreach { description =>
      val ex = intercept[BadRequestException] {
        ResourceNaming.validateVersionDescription(description)
      }
      ex.getMessage should include("'/'")
    }
  }

  it should "accept a null or empty description, which names the version by its number alone" in {
    ResourceNaming.validateVersionDescription(null)
    ResourceNaming.validateVersionDescription("")
  }

  it should "accept any description without a slash" in {
    Seq("second upload", "2024-01 snapshot", "a\\b", "naïve 数据 \uD83D\uDE00", " ")
      .foreach {
        ResourceNaming.validateVersionDescription
      }
  }
}
