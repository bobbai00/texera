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

package org.apache.texera.service.environment

import org.apache.texera.amber.core.workflow.EnvironmentBuildManifest
import org.apache.texera.amber.core.workflow.EnvironmentBuildManifest.{Failed, Made}
import org.apache.texera.common.python.BuildPlace
import org.apache.texera.filespace.Archives.ArchiveException
import org.apache.texera.filespace.{Archives, FileSpace, FileSpaceException, Folders}

import java.io.{IOException, InputStream}
import java.nio.charset.StandardCharsets.UTF_8
import java.nio.file.{Files, NoSuchFileException, Path}
import java.security.MessageDigest
import java.util.HexFormat
import scala.util.control.NonFatal

/** The archives of builds, where their builders upload them. */
trait BuildArchives {

  /** The archive of build `buildKey` from its first byte, for whoever opens it to close. */
  def open(buildKey: String): InputStream
}

/**
  * Puts the builds their builders made into the file space, where computing units run them
  * (design/file-space.md).
  *
  * A build is unpacked at its place under the folder of environments, and what came of it, its
  * manifest ([[EnvironmentBuildManifest]]), is written beside its folder, last. A unit runs a
  * build once its manifest says it is made, so a folder with no manifest is one whose unpacking
  * never finished, which nothing runs. A manifest is written once: the first at a place stands,
  * whoever writes it, and whatever is asked of the place after gives what stands.
  *
  * Nothing here keeps two imports of one build apart: whoever calls [[importBuild]] for a build
  * is the only one who does ([[EnvironmentBuilds]] holds a lock for each).
  */
final class BuildImporter(space: FileSpace, archives: BuildArchives) {

  /**
    * What came of the build at `place`: None while nothing has.
    *
    * @throws FileSpaceException if what is in the manifest's place is not one
    */
  def manifestAt(place: String): Option[EnvironmentBuildManifest] = {
    val file = manifestOf(place)
    val text =
      try Some(new String(Files.readAllBytes(file), UTF_8))
      catch { case _: NoSuchFileException => None }
    text.map(
      EnvironmentBuildManifest
        .fromJson(_)
        .fold(
          why => throw new FileSpaceException(s"$file does not say what came of a build: $why"),
          identity
        )
    )
  }

  /**
    * Says that the build at `place` failed, and why, unless what came of it is said already.
    *
    * @return what came of the build: this failure, or what was said before it
    */
  def fail(place: String, reason: String): EnvironmentBuildManifest = say(place, Failed(reason))

  /**
    * Unpacks the archive of build `buildKey` at `place`, checks that it is the archive its
    * builder made, has the filesystem write it to the disk, and then says that the build is
    * made. A folder that is there with no manifest is removed first.
    *
    * An archive that cannot be unpacked, or is not the one its builder made, is the build's
    * failure, which is said in its manifest: nothing of it is left to run. A build whose
    * manifest is there is left as it is.
    *
    * @param made what the builder said of the build it uploaded
    * @return what came of the build: what this import says, or what was said before it
    * @throws IOException if the archive cannot be read from where it is kept, or the file space
    *                     cannot be written: nothing came of the build, and it can be imported
    *                     again
    */
  def importBuild(buildKey: String, place: String, made: BuildResult): EnvironmentBuildManifest = {
    require(
      BuildPlace.isOne(place) && place.endsWith(s"-${buildKey.take(BuildPlace.KeyDigits)}"),
      s"Build $buildKey is not the build at '$place'."
    )
    manifestAt(place).getOrElse {
      val folder = space.environments.resolve(place)
      Folders.remove(folder)
      space.make(folder.getParent)
      val archive = new ReadArchive(archives.open(buildKey))
      val problem =
        try {
          Archives.unpack(archive, folder)
          Option.when(archive.count != made.bytes || archive.sha256 != made.sha256)(
            s"The build's archive is not the one its builder made: it holds ${archive.count} " +
              s"bytes with the SHA-256 ${archive.sha256}, and the builder made ${made.bytes} " +
              s"bytes with the SHA-256 ${made.sha256}."
          )
        } catch {
          case refused: ArchiveException =>
            // What went wrong where the archive is kept is not the archive's: it is read again.
            archive.failure.foreach { failure =>
              throw new IOException(
                s"The archive of build $buildKey could not be read to its end: " +
                  Option(failure.getMessage).getOrElse(failure.toString),
                failure
              )
            }
            Some(s"The build's archive cannot be unpacked. ${refused.getMessage}")
        }
      problem match {
        case Some(why) =>
          Folders.remove(folder)
          fail(place, why)
        case None =>
          // On the disk before it is said to be made: a build is made once, and for good.
          Folders.settle(folder)
          say(place, Made(made.sha256, made.bytes, made.python, made.packages))
      }
    }
  }

  // Writes what came of the build at `place` unless it is written, and gives what stands.
  private def say(place: String, manifest: EnvironmentBuildManifest): EnvironmentBuildManifest = {
    val file = manifestOf(place)
    space.make(file.getParent)
    space.publish(file, EnvironmentBuildManifest.toJson(manifest).getBytes(UTF_8))
    manifestAt(place).getOrElse(
      throw new FileSpaceException(s"$file is not there, just after it was written.")
    )
  }

  private def manifestOf(place: String): Path = {
    require(BuildPlace.isOne(place), s"'$place' is not the place of a build.")
    space.environments.resolve(EnvironmentBuildManifest.fileOf(place))
  }

  /** An archive as it is read: how many bytes, their digest, and what its reading failed with. */
  private final class ReadArchive(from: InputStream) extends InputStream {
    private val digest = MessageDigest.getInstance("SHA-256")
    private val one = new Array[Byte](1)

    var count = 0L
    var failure: Option[IOException] = None

    /** The digest of what was read: asked once, when all of it was. */
    lazy val sha256: String = HexFormat.of().formatHex(digest.digest())

    override def read(): Int = if (read(one, 0, 1) < 0) -1 else one(0) & 0xff

    override def read(buffer: Array[Byte], offset: Int, length: Int): Int = {
      val read =
        try from.read(buffer, offset, length)
        catch {
          // Whatever the store's client fails with, it is the store's failure.
          case NonFatal(e) =>
            val failed = e match {
              case io: IOException => io
              case other           => new IOException(other.toString, other)
            }
            failure = Some(failed)
            throw failed
        }
      if (read > 0) {
        digest.update(buffer, offset, read)
        count += read
      }
      read
    }

    override def close(): Unit = from.close()
  }
}
