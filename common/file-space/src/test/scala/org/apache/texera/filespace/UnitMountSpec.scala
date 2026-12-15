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

package org.apache.texera.filespace

import org.scalatest.flatspec.AnyFlatSpec
import org.scalatest.matchers.should.Matchers

class UnitMountSpec extends AnyFlatSpec with Matchers {

  "A unit's mount" should "name a folder of the space and where the unit sees it" in {
    val environments = UnitMount("environments", "/var/lib/texera/environments")
    environments.folder shouldBe "environments"
    environments.at shouldBe "/var/lib/texera/environments"

    UnitMount("mounts/42", "/var/lib/texera/mounts/42").folder shouldBe "mounts/42"
  }

  it should "refuse a folder that is not a path in the space" in {
    for (
      folder <- Seq("", "/environments", "environments/", "mounts/../datasets", "..", "a//b", null)
    )
      withClue(s"'$folder'") {
        intercept[IllegalArgumentException](UnitMount(folder, "/mnt")).getMessage shouldBe
          s"A unit mounts a folder of the file space, by its path in it: not '$folder'."
      }
  }

  it should "refuse a place that is not a whole path" in {
    for (at <- Seq("", "/", "var/lib", "/var/../etc", "/var/lib/", "/var//lib", null))
      withClue(s"'$at'") {
        intercept[IllegalArgumentException](UnitMount("environments", at)).getMessage shouldBe
          s"A unit sees a folder of the file space at a whole path: not '$at'."
      }
  }
}
