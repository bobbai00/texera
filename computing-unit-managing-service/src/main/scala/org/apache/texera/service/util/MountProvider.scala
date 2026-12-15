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

import io.fabric8.kubernetes.api.model.{Volume, VolumeBuilder, VolumeMount, VolumeMountBuilder}
import org.apache.texera.common.config.FileSpaceConfig
import org.apache.texera.filespace.UnitMount

/**
  * What a pod of a computing unit needs to have the unit's folders of the file space: the
  * volumes of the pod, and where its container mounts them.
  */
final case class UnitStorage(volumes: Seq[Volume], mounts: Seq[VolumeMount])

object UnitStorage {

  /** Of a unit that is given no folder. */
  val Empty: UnitStorage = UnitStorage(Nil, Nil)
}

/**
  * How the folders of the file space that a computing unit is given reach its machines
  * (design/file-space.md). One implementation for each way to mount, and none for a storage:
  * the mount itself is made by the storage's own volume driver, on every machine that runs a
  * pod of the unit, and never by Texera's code, which says only which folder, where, and
  * read-only.
  */
trait MountProvider {

  /**
    * What each pod of unit `unit` needs to see `mounts`, every one read-only. It is asked for
    * every pod of the unit, and answers the same each time.
    *
    * @throws IllegalArgumentException if two of `mounts` are at one path of the unit
    */
  def mount(unit: Int, mounts: Seq[UnitMount]): UnitStorage

  /**
    * Lets go of what `mount` made for unit `unit`. It is asked when the unit's pods are asked to
    * go, which may be before they are gone, and again when the unit is deleted again: for a unit
    * it made nothing for, it does nothing.
    */
  def unmount(unit: Int): Unit
}

object MountProvider {

  /**
    * The way the file space of profile `profile` (file-space.provider) is mounted on a unit.
    *
    * @param unitsClaim the claim a unit's pods mount their folders from (file-space.units.claim)
    * @throws IllegalStateException if there is none for that profile
    */
  def of(profile: String, unitsClaim: String): MountProvider =
    profile match {
      // One machine: a folder of the node, behind a claim the chart makes for the units.
      case "local" => new ClaimSubPath(unitsClaim)
      case _ =>
        throw new IllegalStateException(
          s"This Texera has no way to mount the file space of profile '$profile' on a " +
            "computing unit."
        )
    }

  /** The way this deployment's file space is mounted on a unit; None where it has none. */
  def forThisDeployment: Option[MountProvider] =
    FileSpaceConfig.provider.map(of(_, FileSpaceConfig.unitsClaim))
}

/**
  * One volume for every unit, over the whole file space, of which a pod mounts sub-folders: the
  * claim `claim`, which the deployment makes in the units' namespace, read-only by the volume's
  * own driver. A unit can reach a folder only if one of its mounts names it, since a sub-folder
  * is all of the volume that its container is given.
  *
  * The volume is every unit's, so nothing is made for a unit and nothing is let go of. Each
  * folder must be there before the pod starts: a missing one stops the pod on a driver's volume,
  * and on a folder of the node the kubelet makes it, owned by root (design/file-space.md,
  * Stage 0).
  *
  * @throws IllegalArgumentException if the claim has no name
  */
final class ClaimSubPath(claim: String) extends MountProvider {
  if (claim == null || claim.trim.isEmpty)
    throw new IllegalArgumentException(
      "The claim that computing units mount the file space from has no name " +
        "(file-space.units.claim)."
    )

  override def mount(unit: Int, mounts: Seq[UnitMount]): UnitStorage =
    if (mounts.isEmpty) UnitStorage.Empty
    else {
      mounts.groupBy(_.at).collectFirst {
        case (at, several) if several.size > 1 =>
          throw new IllegalArgumentException(
            s"A unit sees one folder of the file space at $at: " +
              s"not ${several.map(_.folder).mkString(", ")}."
          )
      }
      val volume = new VolumeBuilder()
        .withName(ClaimSubPath.VolumeName)
        .withNewPersistentVolumeClaim()
        .withClaimName(claim)
        // Read-only where the volume is mounted on the machine, which a container's own
        // read-only mount is not.
        .withReadOnly(true)
        .endPersistentVolumeClaim()
        .build()
      UnitStorage(
        Seq(volume),
        mounts.map(mount =>
          new VolumeMountBuilder()
            .withName(ClaimSubPath.VolumeName)
            .withSubPath(mount.folder)
            .withMountPath(mount.at)
            .withReadOnly(true)
            .build()
        )
      )
    }

  override def unmount(unit: Int): Unit = ()
}

object ClaimSubPath {

  /** The volume's name in a pod of a unit. */
  val VolumeName: String = "file-space"
}
