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

package org.apache.texera.amber.core.storage.util

import org.scalatest.flatspec.AnyFlatSpec
import org.scalatest.matchers.should.Matchers

/**
  * The pure parts of [[S3VersionedFileStorageClient]]. What it does against a real object store
  * and database is checked, next to LakeFS, by the file service's
  * `VersionedFileStorageClientBehaviors`.
  */
class S3VersionedFileStorageClientSpec extends AnyFlatSpec with Matchers {

  private def disposition(path: String): String =
    S3VersionedFileStorageClient.attachmentDisposition(path)

  "attachmentDisposition" should "name the last path segment" in {
    disposition("x.csv") shouldBe "attachment; filename=x.csv"
    disposition("data/2024/x.csv") shouldBe "attachment; filename=x.csv"
  }

  it should "quote a name that is not a MIME token, escaping quotes and backslashes" in {
    disposition("file one.csv") shouldBe "attachment; filename=\"file one.csv\""
    disposition("a;b=c.txt") shouldBe "attachment; filename=\"a;b=c.txt\""
    disposition("say \"hi\".txt") shouldBe "attachment; filename=\"say \\\"hi\\\".txt\""
    disposition("back\\slash.txt") shouldBe "attachment; filename=\"back\\\\slash.txt\""
  }

  it should "percent-encode a name with non-ASCII characters as UTF-8" in {
    disposition("données/été.txt") shouldBe "attachment; filename*=utf-8''%C3%A9t%C3%A9.txt"
    disposition("数据 100%.csv") shouldBe
      "attachment; filename*=utf-8''%E6%95%B0%E6%8D%AE%20100%25.csv"
    disposition("it's*é.txt") shouldBe "attachment; filename*=utf-8''it%27s%2A%C3%A9.txt"
  }
}
