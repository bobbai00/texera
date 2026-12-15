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

package org.apache.texera.common.config

import org.scalatest.flatspec.AnyFlatSpec
import org.scalatest.matchers.should.Matchers

class FileSpaceConfigSpec extends AnyFlatSpec with Matchers {

  // `${?VAR}` in HOCON can be satisfied by an OS env var or a JVM system property.
  private def ifUnset(name: String)(assertion: => Any): Unit =
    if (!sys.env.contains(name) && !sys.props.contains(name)) assertion

  "FileSpaceConfig" should "have no file space unless a deployment provides one" in {
    ifUnset("TEXERA_FILE_SPACE_PROVIDER")(FileSpaceConfig.provider shouldBe None)
  }

  it should "say where the space is mounted, and which claim units mount" in {
    ifUnset("TEXERA_FILE_SPACE_ROOT")(FileSpaceConfig.root shouldBe "/var/lib/texera/file-space")
    ifUnset("TEXERA_FILE_SPACE_UNITS_CLAIM")(
      FileSpaceConfig.unitsClaim shouldBe "texera-file-space-units"
    )
  }

  it should "say where a unit sees its folders: beside the builds of environments, not in the space the services mount" in {
    ifUnset("TEXERA_FILE_SPACE_UNITS_MOUNTS") {
      FileSpaceConfig.unitsMounts shouldBe "/var/lib/texera/mounts"
      ifUnset("TEXERA_FILE_SPACE_ROOT") {
        FileSpaceConfig.unitsMounts should not startWith FileSpaceConfig.root
      }
    }
  }

  it should "give each unit a folder of its own there, named by the unit's id" in {
    FileSpaceConfig.unitFolder(42) shouldBe s"${FileSpaceConfig.unitsMounts}/42"
    FileSpaceConfig.unitFolder(7) should not be FileSpaceConfig.unitFolder(77)
    ifUnset("TEXERA_FILE_SPACE_UNITS_MOUNTS") {
      FileSpaceConfig.unitFolder(42) shouldBe "/var/lib/texera/mounts/42"
    }
  }

  it should "wait five seconds for a file a unit was given to show in its folder" in {
    ifUnset("TEXERA_FILE_SPACE_UNITS_WAIT_SECONDS")(FileSpaceConfig.unitsWaitSeconds shouldBe 5L)
  }

  "A profile's name" should "be one this Texera has" in {
    FileSpaceConfig.profileOf("local") shouldBe Some("local")
    FileSpaceConfig.profileOf(" local ") shouldBe Some("local")
  }

  it should "be none for a deployment without a file space" in {
    FileSpaceConfig.profileOf("none") shouldBe None
  }

  it should "be refused when this Texera has no such profile" in {
    for (named <- Seq("juicefs", "", "Local", null)) withClue(s"'$named'") {
      intercept[IllegalStateException](FileSpaceConfig.profileOf(named)).getMessage shouldBe
        s"file-space.provider is one of none, local: not '$named'."
    }
  }
}
