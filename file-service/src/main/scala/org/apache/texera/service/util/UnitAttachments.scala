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

import com.typesafe.scalalogging.LazyLogging
import jakarta.ws.rs.core.Response
import jakarta.ws.rs.{
  BadRequestException,
  ClientErrorException,
  ForbiddenException,
  NotFoundException,
  ServiceUnavailableException
}
import org.apache.texera.dao.SqlServer
import org.apache.texera.dao.SqlServer.withTransaction
import org.apache.texera.dao.jooq.generated.Tables.{
  COMPUTING_UNIT_ATTACHMENT,
  RESOURCE,
  WORKFLOW_COMPUTING_UNIT
}
import org.apache.texera.dao.jooq.generated.enums.ResourceKindEnum
import org.apache.texera.filespace.{Attacher, FileSpace, HardLinks, UnitFolders, VersionPlace}
import org.apache.texera.resource.{AccessLevel, ComputingUnits}
import org.apache.texera.service.resource.ResourceStorage
import org.apache.texera.service.util.UnitAttachments.{LockClass, Swept, storageOf}
import org.jooq.DSLContext
import org.jooq.impl.DSL

import java.nio.file.LinkOption.NOFOLLOW_LINKS
import java.nio.file.{Files, NoSuchFileException}
import java.time.{Duration, Instant}
import scala.collection.mutable
import scala.jdk.CollectionConverters._
import scala.util.control.NonFatal

object UnitAttachments {

  // The first key of the advisory locks taken here; the second is the unit's id.
  private[util] val LockClass: Int = 0x74650004

  /**
    * How long a folder of `mounts` that is no unit's is left: a unit that is being made has its
    * folder before its row can be read.
    */
  val LeftAfter: Duration = Duration.ofHours(1)

  /** How long an attach waits for a sweep of its unit to be done, before it gives up. */
  val WaitsFor: Duration = Duration.ofSeconds(30)

  // How long after an attach found its unit held it asks again.
  private val AsksAgainAfterMillis = 100L

  /**
    * What a round of [[UnitAttachments.sweep]] did.
    *
    * @param unitsRemoved  the folders removed of units that ended, or that were never made
    * @param versionsTaken the versions taken from units that still run
    * @param rowsDeleted   the rows deleted of what was taken
    * @param errors        the units that could not be swept: each is swept again next round
    */
  final case class Swept(
      unitsRemoved: Int = 0,
      versionsTaken: Int = 0,
      rowsDeleted: Int = 0,
      errors: Int = 0
  ) {
    def +(other: Swept): Swept =
      Swept(
        unitsRemoved + other.unitsRemoved,
        versionsTaken + other.versionsTaken,
        rowsDeleted + other.rowsDeleted,
        errors + other.errors
      )
  }

  // What keeps the versions of each kind the file space names.
  private val Storages: Map[String, ResourceStorage[_, _, _]] =
    Map(FileSpace.Datasets -> ResourceStorage.Dataset, FileSpace.Models -> ResourceStorage.Model)

  private def storageOf(kind: String): ResourceStorage[_, _, _] = Storages(kind)

  // The kind the file space names a resource's versions under; None for one that has none.
  private def kindOf(kind: ResourceKindEnum): Option[String] =
    Storages.collectFirst { case (named, storage) if storage.kind.kind == kind => named }
}

/**
  * What computing units are given of datasets and of models (design/file-space.md). A unit reads
  * a version's files in its own folder of the file space, `mounts/<unit>`, which every machine
  * of the unit has mounted read-only: giving it a file makes a link there ([[HardLinks]]), and a
  * row says who asked for the version, and whether for all of it (computing_unit_attachment).
  * The links stay while one who asked may still read the version and run on the unit; [[sweep]]
  * takes the rest.
  *
  * An attach records its rows before it makes a link, and a sweep reads a unit's rows and takes
  * what none of them names while it holds the unit alone. So a sweep takes nothing that is being
  * linked: whoever attaches recorded before the sweep read, which then leaves the version, or
  * records once the sweep is done. An attach holds the unit only while it records, and holds
  * no connection while it waits for a sweep or while it links: a sweep that has much to take
  * from one unit keeps nothing else of the service waiting.
  *
  * A unit's folder is made with the unit, before its pods, by the service that makes units. It
  * is removed here once the unit has ended: this service writes into it, so only here is it
  * known what is still being written.
  *
  * @param space     the service's file space
  * @param sharing   whether the deployment lets a unit be used by others than its owner
  * @param leftAfter how long a folder that is no unit's is left ([[UnitAttachments.LeftAfter]])
  * @param waitsFor  how long an attach waits for a sweep of its unit
  *                  ([[UnitAttachments.WaitsFor]])
  * @param linking   how a unit is given a version in a file space: by hard links
  */
class UnitAttachments(
    space: FileSpace,
    sharing: Boolean = ComputingUnits.sharingEnabled,
    leftAfter: Duration = UnitAttachments.LeftAfter,
    waitsFor: Duration = UnitAttachments.WaitsFor,
    linking: FileSpace => Attacher = new HardLinks(_)
) extends LazyLogging {

  private val units = new UnitFolders(space)
  private val attacher: Attacher = linking(space)

  private def context: DSLContext = SqlServer.getInstance().createDSLContext()

  /**
    * Gives unit `cuid`, for user `uid`, the files at `places` and every file of the versions at
    * `whole`: each a file of a version of a dataset or of a model, or such a version, by its
    * place in the file space (`datasets/7/3/raw/visits.csv`, `models/9/1`). What the unit has
    * is left, so an attach that is asked again goes on where the one before stopped, and one
    * that names more adds it.
    *
    * @throws BadRequestException  if one of `places` is not the place of a file, or one of
    *                              `whole` not the place of a version
    * @throws ForbiddenException   if the user may not run on the unit, or if a version is not
    *                              there or is not the user's to read
    * @throws ClientErrorException with 409, if the unit has ended or has no folder
    * @throws NotFoundException    if a version has no file at one of the paths: the unit is
    *                              given nothing of that version then
    * @throws ServiceUnavailableException if a sweep held the unit for as long as this waits
    */
  def attach(cuid: Int, uid: Integer, places: Seq[String], whole: Seq[String] = Nil): Unit = {
    val files = places
      .map { place =>
        VersionPlace.fileAt(place).getOrElse {
          throw new BadRequestException(
            s"'$place' is not the place of a file of a dataset or of a model in the file space."
          )
        }
      }
      .groupMap(_._1)(_._2)
    val wholes = whole.map { place =>
      VersionPlace.parse(place).getOrElse {
        throw new BadRequestException(
          s"'$place' is not the place of a version of a dataset or of a model in the file space."
        )
      }
    }.toSet
    // What to give of each version: None for all of it, whatever files of it are named too.
    val asked: Seq[(VersionPlace, Option[Seq[String]])] =
      (files.keySet ++ wholes).toSeq
        // In one order, so that two attaches that name the same versions record them in turn.
        .sortBy(version => (version.kind, version.id, version.version))
        .map(version => version -> Option.unless(wholes(version))(files(version).distinct))
    val until = System.nanoTime() + waitsFor.toNanos
    while (!recorded(cuid, uid, asked.map { case (version, of) => version -> of.isEmpty })) {
      if (System.nanoTime() - until >= 0)
        throw new ServiceUnavailableException(
          s"Computing unit $cuid is busy: what it may no longer read is being taken from it. " +
            "Try again in a moment.",
          java.lang.Long.valueOf(1L)
        )
      Thread.sleep(UnitAttachments.AsksAgainAfterMillis)
    }
    asked.foreach {
      case (version, paths) =>
        try attacher.attach(cuid, version, paths)
        catch {
          case missing: NoSuchFileException =>
            // The unit ended since, and its folder went with it.
            requireFolder(cuid)
            throw new NotFoundException(
              s"A file to attach to computing unit $cuid is not there: " +
                s"${Option(missing.getReason).getOrElse(missing.getMessage)}."
            )
        }
    }
  }

  // Records that `uid` asked for `versions` for the unit, each whole or not, if they may:
  // false, with nothing recorded, while a sweep holds the unit or waits for it. Whoever waits
  // asks again, so that none of the service's connections is held meanwhile.
  private def recorded(cuid: Int, uid: Integer, versions: Seq[(VersionPlace, Boolean)]): Boolean =
    withTransaction(context) { tx =>
      val held = hold(tx, cuid)
      if (held) {
        requireUsable(tx, cuid, uid)
        versions.foreach { case (version, _) => requireReadable(tx, version, uid) }
        versions.foreach { case (version, whole) => record(tx, cuid, uid, version, whole) }
      }
      held
    }

  /**
    * One round: takes from each unit that has a folder every version that no row gives it any
    * more, and removes the folders of the units that have ended. A row gives a unit a version
    * while its user may read the version and run on the unit, and the version is there.
    */
  def sweep(): Swept = {
    val swept = units.all.map { unit =>
      try sweepUnit(unit)
      catch {
        case NonFatal(failure) =>
          logger.warn(s"What computing unit $unit was given could not be swept.", failure)
          Swept(errors = 1)
      }
    }
    // Of the units that ended, with a folder or without one: no row gives them anything.
    val left = context
      .deleteFrom(COMPUTING_UNIT_ATTACHMENT)
      .where(
        COMPUTING_UNIT_ATTACHMENT.CUID.in(
          DSL
            .select(WORKFLOW_COMPUTING_UNIT.CUID)
            .from(WORKFLOW_COMPUTING_UNIT)
            .where(WORKFLOW_COMPUTING_UNIT.TERMINATE_TIME.isNotNull)
        )
      )
      .execute()
    swept.foldLeft(Swept(rowsDeleted = left))(_ + _)
  }

  /**
    * Sweeps one unit, which it holds alone from before it reads the unit's rows until it has
    * taken what they do not name. Visible for testing.
    */
  private[util] def sweepUnit(unit: Int): Swept = withTransaction(context)(sweep(_, unit))

  private def sweep(tx: DSLContext, unit: Int): Swept = {
    holdAlone(tx, unit)
    val folder = units.folderOf(unit)
    ComputingUnits.find(tx, Integer.valueOf(unit)) match {
      // Another of the service swept it while this one waited for the unit.
      case None if !Files.isDirectory(folder, NOFOLLOW_LINKS) => Swept()
      case None                                               =>
        // No unit's, or a unit's that is being made: its row cannot be read yet.
        val before = Instant.now().minus(leftAfter)
        if (Files.getLastModifiedTime(folder, NOFOLLOW_LINKS).toInstant.isBefore(before)) {
          units.remove(unit)
          Swept(unitsRemoved = 1)
        } else Swept()
      case Some(ended) if ended.terminateTime != null =>
        // Its rows go with those of every unit that ended.
        units.remove(unit)
        Swept(unitsRemoved = 1)
      case Some(_) =>
        val runs = mutable.Map.empty[Integer, Boolean]
        val reads = mutable.Map.empty[(VersionPlace, Integer), Boolean]
        val rows = tx
          .select(
            COMPUTING_UNIT_ATTACHMENT.RID,
            COMPUTING_UNIT_ATTACHMENT.VNO,
            COMPUTING_UNIT_ATTACHMENT.UID,
            RESOURCE.KIND
          )
          .from(COMPUTING_UNIT_ATTACHMENT)
          .join(RESOURCE)
          .on(RESOURCE.RID.eq(COMPUTING_UNIT_ATTACHMENT.RID))
          .where(COMPUTING_UNIT_ATTACHMENT.CUID.eq(Integer.valueOf(unit)))
          .fetch()
          .asScala
          .toSeq
        val (kept, stale) = rows.partition { row =>
          val uid = row.value3()
          UnitAttachments.kindOf(row.value4()).exists { kind =>
            val version = VersionPlace(kind, row.value1(), row.value2())
            runs.getOrElseUpdate(uid, runsOn(tx, unit, uid)) &&
            reads.getOrElseUpdate((version, uid), readable(tx, version, uid))
          }
        }
        stale.foreach { row =>
          tx.deleteFrom(COMPUTING_UNIT_ATTACHMENT)
            .where(COMPUTING_UNIT_ATTACHMENT.CUID.eq(Integer.valueOf(unit)))
            .and(COMPUTING_UNIT_ATTACHMENT.RID.eq(row.value1()))
            .and(COMPUTING_UNIT_ATTACHMENT.VNO.eq(row.value2()))
            .and(COMPUTING_UNIT_ATTACHMENT.UID.eq(row.value3()))
            .execute()
        }
        val keep = kept.flatMap { row =>
          UnitAttachments.kindOf(row.value4()).map(VersionPlace(_, row.value1(), row.value2()))
        }.toSet
        val taken = attacher.sweep(unit, keep)
        if (taken.nonEmpty)
          logger.info(
            s"Computing unit $unit no longer has ${taken.mkString(", ")}: none who asked for " +
              "them may still read them there."
          )
        Swept(versionsTaken = taken.size, rowsDeleted = stale.size)
    }
  }

  private def runsOn(tx: DSLContext, cuid: Int, uid: Integer): Boolean =
    ComputingUnits.levelOf(tx, Integer.valueOf(cuid), uid, sharing) >= AccessLevel.Write

  // Whether the version is there, and `uid`'s to read: a folder that no row names is no version.
  private def readable(tx: DSLContext, version: VersionPlace, uid: Integer): Boolean = {
    val storage = storageOf(version.kind)
    storage.kind.levelOf(tx, Integer.valueOf(version.id), uid) >= AccessLevel.Read &&
    storage.hasVersion(tx, Integer.valueOf(version.id), Integer.valueOf(version.version))
  }

  private def requireUsable(tx: DSLContext, cuid: Int, uid: Integer): Unit = {
    if (!runsOn(tx, cuid, uid))
      throw new ForbiddenException(s"You may not run workflows on computing unit $cuid.")
    if (ComputingUnits.find(tx, Integer.valueOf(cuid)).forall(_.terminateTime != null))
      throw new ClientErrorException(
        s"Computing unit $cuid has ended.",
        Response.Status.CONFLICT
      )
    requireFolder(cuid)
  }

  private def requireFolder(cuid: Int): Unit =
    if (!Files.isDirectory(units.folderOf(cuid), NOFOLLOW_LINKS))
      throw new ClientErrorException(
        s"Computing unit $cuid has no folder in the file space, so it can be given no file. " +
          "Make a new computing unit.",
        Response.Status.CONFLICT
      )

  // One answer for a version that is not there and for one that is not the user's to read, so
  // that asking tells nothing of what the user may not see.
  private def requireReadable(tx: DSLContext, version: VersionPlace, uid: Integer): Unit =
    if (!readable(tx, version, uid))
      throw new ForbiddenException(
        s"Version ${version.version} of ${storageOf(version.kind).kind.label} ${version.id} " +
          "is not there, or you may not read it."
      )

  // One row for the unit, the version and the user. A version the user asked for whole stays
  // whole in it, whatever of it the user asks for later.
  private def record(
      tx: DSLContext,
      cuid: Int,
      uid: Integer,
      version: VersionPlace,
      whole: Boolean
  ): Unit = {
    val row = tx
      .insertInto(COMPUTING_UNIT_ATTACHMENT)
      .set(COMPUTING_UNIT_ATTACHMENT.CUID, Integer.valueOf(cuid))
      .set(COMPUTING_UNIT_ATTACHMENT.RID, Integer.valueOf(version.id))
      .set(COMPUTING_UNIT_ATTACHMENT.VNO, Integer.valueOf(version.version))
      .set(COMPUTING_UNIT_ATTACHMENT.UID, uid)
      .set(COMPUTING_UNIT_ATTACHMENT.WHOLE, java.lang.Boolean.valueOf(whole))
    if (whole)
      row
        .onConflict(
          COMPUTING_UNIT_ATTACHMENT.CUID,
          COMPUTING_UNIT_ATTACHMENT.RID,
          COMPUTING_UNIT_ATTACHMENT.VNO,
          COMPUTING_UNIT_ATTACHMENT.UID
        )
        .doUpdate()
        .set(COMPUTING_UNIT_ATTACHMENT.WHOLE, java.lang.Boolean.TRUE)
        .execute()
    else row.onConflictDoNothing().execute()
  }

  // Held by each attach while it records, with other attaches, until the transaction ends:
  // false, with nothing held, while a sweep holds the unit or waits for it.
  private def hold(tx: DSLContext, cuid: Int): Boolean =
    tx.fetchOne(
      "select pg_try_advisory_xact_lock_shared(?, ?)",
      Int.box(LockClass),
      Int.box(cuid)
    ).get(0, classOf[java.lang.Boolean])
      .booleanValue

  // Held by a sweep of the unit, alone, from before it reads the unit's rows until it has
  // taken what they do not name; until the transaction ends.
  private def holdAlone(tx: DSLContext, cuid: Int): Unit =
    tx.fetch("select pg_advisory_xact_lock(?, ?)", Int.box(LockClass), Int.box(cuid))
}
