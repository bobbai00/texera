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

import org.scalatest.flatspec.AnyFlatSpec
import org.scalatest.matchers.should.Matchers

/**
  * What a `Range` header asks of a file (RFC 9110, section 14): one range of bytes is answered
  * in part, a range the file has no byte of is refused, and anything else is ignored.
  */
class ByteRangeSpec extends AnyFlatSpec with Matchers {
  import ByteRange._

  "A request with no Range header" should "ask for the whole file" in {
    ByteRange.of(null, 1000) shouldBe Whole
    ByteRange.of(null, 0) shouldBe Whole
  }

  "A range from a first byte to a last" should "be the bytes between the two, both of them in it" in {
    ByteRange.of("bytes=0-99", 1000) shouldBe Part(0, 99)
    ByteRange.of("bytes=100-199", 1000) shouldBe Part(100, 199)
    ByteRange.of("bytes=0-0", 1000) shouldBe Part(0, 0)
    ByteRange.of("bytes=999-999", 1000) shouldBe Part(999, 999)
    ByteRange.of("bytes=0-999", 1000) shouldBe Part(0, 999)
  }

  it should "end with the file when it asks for more than the file has" in {
    ByteRange.of("bytes=990-2000", 1000) shouldBe Part(990, 999)
    ByteRange.of("bytes=0-1000", 1000) shouldBe Part(0, 999)
    ByteRange.of("bytes=0-999999999999999999", 1) shouldBe Part(0, 0)
  }

  it should "not be satisfiable when it begins where the file has ended" in {
    ByteRange.of("bytes=1000-1001", 1000) shouldBe NotSatisfiable
    ByteRange.of("bytes=5000-6000", 1000) shouldBe NotSatisfiable
    ByteRange.of("bytes=0-0", 0) shouldBe NotSatisfiable
  }

  it should "be ignored when its last byte is before its first" in {
    ByteRange.of("bytes=5-1", 1000) shouldBe Whole
    // Before the file is asked whether it has the first byte: the range is not one.
    ByteRange.of("bytes=5000-1", 1000) shouldBe Whole
  }

  "A range from a first byte on" should "go to the end of the file" in {
    ByteRange.of("bytes=100-", 1000) shouldBe Part(100, 999)
    ByteRange.of("bytes=0-", 1000) shouldBe Part(0, 999)
    ByteRange.of("bytes=999-", 1000) shouldBe Part(999, 999)
  }

  it should "not be satisfiable when it begins where the file has ended" in {
    ByteRange.of("bytes=1000-", 1000) shouldBe NotSatisfiable
    ByteRange.of("bytes=0-", 0) shouldBe NotSatisfiable
  }

  "A range of the last bytes" should "be that many bytes at the end of the file" in {
    ByteRange.of("bytes=-10", 1000) shouldBe Part(990, 999)
    ByteRange.of("bytes=-1", 1000) shouldBe Part(999, 999)
    ByteRange.of("bytes=-1000", 1000) shouldBe Part(0, 999)
  }

  it should "be the whole file when the file has fewer bytes than that" in {
    ByteRange.of("bytes=-5000", 1000) shouldBe Part(0, 999)
  }

  it should "not be satisfiable when it asks for no byte, or the file has none" in {
    ByteRange.of("bytes=-0", 1000) shouldBe NotSatisfiable
    ByteRange.of("bytes=-1", 0) shouldBe NotSatisfiable
  }

  "A part" should "say how many bytes it has" in {
    Part(0, 0).length shouldBe 1
    Part(100, 199).length shouldBe 100
    Part(0, 999).length shouldBe 1000
  }

  "A range with spaces around it" should "be read as the range" in {
    ByteRange.of(" bytes=10-19 ", 1000) shouldBe Part(10, 19)
    ByteRange.of("bytes= 10-19", 1000) shouldBe Part(10, 19)
  }

  "A header that is not one range of bytes" should "be ignored, and the whole file asked for" in {
    Seq(
      "",
      " ",
      "bytes",
      "bytes=",
      "bytes=-",
      "bytes=a-b",
      "bytes=1-b",
      "bytes=a-1",
      "bytes=1",
      "bytes=--1",
      "bytes=1--2",
      "bytes=+1-2",
      "bytes=0x10-0x20",
      "bytes=1.5-2",
      "bytes=1 - 2",
      // Several ranges at once would be a multipart answer.
      "bytes=0-1,5-6",
      "bytes=0-1, 5-6",
      "bytes=0-,-1",
      // Another unit, and the unit written another way: a range unit is case-sensitive.
      "items=0-1",
      "Bytes=0-1",
      "BYTES=0-1",
      "0-99",
      "=0-99"
    ).foreach { header =>
      withClue(s"'$header': ") {
        ByteRange.of(header, 1000) shouldBe Whole
      }
    }
  }

  "A position too long to be the place of a byte in any file" should "be ignored" in {
    // Nineteen digits and more do not fit the number a place is read as.
    ByteRange.of("bytes=9999999999999999999-", 1000) shouldBe Whole
    ByteRange.of("bytes=0-9999999999999999999", 1000) shouldBe Whole
    ByteRange.of("bytes=-9999999999999999999", 1000) shouldBe Whole
    // Eighteen digits do: a place no file has a byte at.
    ByteRange.of("bytes=999999999999999999-", 1000) shouldBe NotSatisfiable
    ByteRange.of("bytes=-999999999999999999", 1000) shouldBe Part(0, 999)
  }
}
