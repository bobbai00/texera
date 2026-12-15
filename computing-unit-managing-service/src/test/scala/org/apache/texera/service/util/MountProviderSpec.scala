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

import org.apache.texera.common.config.FileSpaceConfig
import org.apache.texera.filespace.UnitMount
import org.scalatest.flatspec.AnyFlatSpec
import org.scalatest.matchers.should.Matchers

/**
  * How the folders of the file space that a computing unit is given reach its pods: what a
  * provider answers for a unit, built here and read back, with no cluster. That a pod of a unit
  * carries the answer is `KubernetesClientSpec`'s; that a folder mounted this way is read-only on
  * a real volume was measured before any of this was written (design/file-space.md, Stage 0).
  */
class MountProviderSpec extends AnyFlatSpec with Matchers {

  private val environments = UnitMount("environments", "/var/lib/texera/environments")
  private val ofUnit42 = UnitMount("mounts/42", "/var/lib/texera/mounts/42")

  private def unitsClaim = new ClaimSubPath("texera-file-space-units")

  "ClaimSubPath" should "give a unit one volume, whatever it mounts: the units' claim, read-only" in {
    val storage = unitsClaim.mount(42, Seq(environments, ofUnit42))

    storage.volumes should have size 1
    val volume = storage.volumes.head
    volume.getName shouldBe ClaimSubPath.VolumeName
    volume.getPersistentVolumeClaim.getClaimName shouldBe "texera-file-space-units"
    // Read-only where the volume is mounted on the machine, not only inside the container.
    volume.getPersistentVolumeClaim.getReadOnly shouldBe true
    // And nothing else: no disk of the pod's own, and no folder of the machine.
    volume.getEmptyDir shouldBe null
    volume.getHostPath shouldBe null
  }

  it should "mount each folder as a sub-folder of that volume, where the unit sees it, read-only" in {
    val storage = unitsClaim.mount(42, Seq(environments, ofUnit42))

    storage.mounts.map(mount =>
      (mount.getName, mount.getSubPath, mount.getMountPath, mount.getReadOnly)
    ) shouldBe Seq(
      (ClaimSubPath.VolumeName, "environments", "/var/lib/texera/environments", true),
      (ClaimSubPath.VolumeName, "mounts/42", "/var/lib/texera/mounts/42", true)
    )
    // No mount of the machine reaches the pod through it, and none of the pod's the machine.
    storage.mounts.map(_.getMountPropagation).distinct shouldBe Seq(null)
    storage.mounts.map(_.getSubPathExpr).distinct shouldBe Seq(null)
  }

  it should "answer the same for every pod of a unit, and name no unit in the volume" in {
    val provider = unitsClaim

    provider.mount(42, Seq(environments)) shouldBe provider.mount(42, Seq(environments))
    // The volume is every unit's: which folders a unit has of it is in its mounts alone.
    provider.mount(42, Seq(environments)).volumes shouldBe
      provider.mount(43, Seq(environments)).volumes
  }

  it should "give a unit that mounts nothing no volume" in {
    unitsClaim.mount(42, Nil) shouldBe UnitStorage.Empty
    UnitStorage.Empty.volumes shouldBe empty
    UnitStorage.Empty.mounts shouldBe empty
  }

  it should "refuse two folders at one path of the unit" in {
    val twice = Seq(environments, UnitMount("mounts/42", "/var/lib/texera/environments"))

    val refused = the[IllegalArgumentException] thrownBy unitsClaim.mount(42, twice)

    refused.getMessage shouldBe
      "A unit sees one folder of the file space at /var/lib/texera/environments: " +
        "not environments, mounts/42."
  }

  it should "let go of nothing when a unit goes, as the volume is every unit's" in {
    val provider = unitsClaim
    val before = provider.mount(42, Seq(environments))

    noException should be thrownBy provider.unmount(42)
    // A unit that never mounted, too.
    noException should be thrownBy provider.unmount(7)

    provider.mount(43, Seq(environments)) shouldBe before
  }

  it should "refuse a claim with no name" in {
    Seq("", "  ", null).foreach { name =>
      withClue(s"'$name': ") {
        the[IllegalArgumentException] thrownBy new ClaimSubPath(name) should have message
          "The claim that computing units mount the file space from has no name " +
            "(file-space.units.claim)."
      }
    }
  }

  "MountProvider.of" should "mount the folders of the local profile from the units' claim" in {
    val storage = MountProvider.of("local", "claim-of-this-deployment").mount(1, Seq(environments))

    storage.volumes.map(_.getPersistentVolumeClaim.getClaimName) shouldBe
      Seq("claim-of-this-deployment")
    storage.mounts.map(_.getSubPath) shouldBe Seq("environments")
  }

  it should "have a way to mount for every profile this Texera has" in {
    FileSpaceConfig.Profiles should not be empty
    FileSpaceConfig.Profiles.foreach { profile =>
      withClue(s"$profile: ")(noException should be thrownBy MountProvider.of(profile, "a-claim"))
    }
  }

  it should "refuse a profile it has no way to mount for" in {
    Seq("ceph", "none", "LOCAL", "").foreach { profile =>
      withClue(s"'$profile': ") {
        the[IllegalStateException] thrownBy MountProvider.of(profile, "a-claim") should have message
          s"This Texera has no way to mount the file space of profile '$profile' on a " +
            "computing unit."
      }
    }
  }

  "MountProvider.forThisDeployment" should "be none where the deployment has no file space" in {
    // As this suite is configured (file-space.provider = none): a unit is given no folder.
    FileSpaceConfig.provider shouldBe None
    MountProvider.forThisDeployment shouldBe None
  }
}
