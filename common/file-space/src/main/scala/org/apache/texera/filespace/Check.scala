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

import scala.concurrent.duration.FiniteDuration

/**
  * One thing the file space needs of the filesystem under it.
  *
  * @param says the need in words, as a report prints it
  */
sealed abstract class Check(val says: String) {

  /** Whether a filesystem that fails this check cannot hold the file space. */
  def required: Boolean = true
}

object Check {

  /** A check that is reported and not required: the design leans on it without breaking. */
  sealed trait Reported extends Check {
    override def required: Boolean = false
  }

  case object Writable extends Check("a folder can be made in it")

  // A version shares the files it keeps with the version before it, and a unit is given a
  // version, by hard links. Versions are read-only, and no file of one may change.
  case object HardLink extends Check("a hard link in another folder is the same file")
  case object HardLinkOfReadOnly extends Check("a read-only file takes a hard link from its owner")
  case object HardLinkOutlives extends Check("a hard link outlives the name it was made from")
  case object HardLinkTime extends Check("a hard link leaves the file's time alone")
  case object HardLinkCount
      extends Check(s"one file takes ${Conformance.count(Conformance.LinksNeeded)} hard links")

  // A build of an environment is a tree of programs, symbolic links and modes, run in place.
  case object SymbolicLink extends Check("a symbolic link keeps its target and leads to it")
  case object Mode extends Check("a mode is kept, and a read-only file refuses its owner's write")
  case object Program extends Check("a program runs from the folder")

  // A manifest is written under another name and renamed into place, so that a reader finds it
  // whole or not at all. Nothing in the file space renames a file over one that is being read.
  case object RenameIntoPlace
      extends Check("a file renamed to a new name is found whole or not at all")
  case object RenameOver
      extends Check("a file renamed over another is found whole, old or new")
      with Reported

  // An upload arrives in parts, in any order.
  case object Offset extends Check("a file is written at any offset, by two writers at once")
  case object LargeOffset extends Check("a file is written past 4 GiB")
  case object Sync extends Check("fsync of a file is accepted")
  case object SyncFolder extends Check("fsync of a folder is accepted") with Reported

  // People name the files of a dataset.
  case object Names extends Check("long, Unicode and odd names come back as they were given")
  case object ControlCharacterNames
      extends Check("names with a tab or a new line come back as they were given")
      with Reported
  case object Listing extends Check("a folder lists each of its entries once")

  // A run that has a file open when its version is taken from the unit reads it to the end.
  case object OpenAfterRemoval
      extends Check("an open file stays readable when its last name is removed")
      with Reported

  // A unit mounts its folders a second time, read-only, and reads what a service just made.
  case object ReadOnlySame extends Check("the read-only mount shows the same folder")
  case object ReadOnlyRefuses extends Check("the read-only mount refuses every change")
  case object ReadOnlyProgram extends Check("a program runs from the read-only mount")
  case object ReadOnlySees
      extends Check("the read-only mount shows a new name, and loses a removed one, in time")

  case object Removal extends Check("what the check made is removed")

  /** Every check, in the order it is made and reported. */
  val all: Seq[Check] = Seq(
    Writable,
    HardLink,
    HardLinkOfReadOnly,
    HardLinkOutlives,
    HardLinkTime,
    HardLinkCount,
    SymbolicLink,
    Mode,
    Program,
    RenameIntoPlace,
    RenameOver,
    Offset,
    LargeOffset,
    Sync,
    SyncFolder,
    Names,
    ControlCharacterNames,
    Listing,
    OpenAfterRemoval,
    ReadOnlySame,
    ReadOnlyRefuses,
    ReadOnlyProgram,
    ReadOnlySees,
    Removal
  )

  /** The checks that need the folder mounted a second time, read-only. */
  val ofReadOnlyMount: Seq[Check] =
    Seq(ReadOnlySame, ReadOnlyRefuses, ReadOnlyProgram, ReadOnlySees)
}

/** How a check ended. */
sealed trait Result

object Result {
  case object Passed extends Result
  final case class Failed(why: String) extends Result

  /** The check could not be made here; `why` says what it lacked. */
  final case class Skipped(why: String) extends Result
}

/** How one check ended, and what it measured on the way. */
final case class Finding(check: Check, result: Result, measured: Option[String] = None)

/** How many hard links one file took, and whether the filesystem refused it one more. */
final case class Links(count: Int, refused: Boolean)

/**
  * What the conformance check found in a folder.
  *
  * @param findings  one for each check, in the order of [[Check.all]]
  * @param links     how many hard links one file took, when that was reached
  * @param seenAfter the longest the read-only mount took to show a new name, when one was given
  */
final case class Report(
    findings: Seq[Finding],
    links: Option[Links],
    seenAfter: Option[FiniteDuration]
) {

  def of(check: Check): Finding = findings.find(_.check == check).get

  /** The required checks that failed. */
  def failed: Seq[Finding] =
    findings.filter(finding => finding.check.required && finding.result.isInstanceOf[Result.Failed])

  /** Whether the folder can hold the file space, as far as it was checked. */
  def conforms: Boolean = failed.isEmpty
}
