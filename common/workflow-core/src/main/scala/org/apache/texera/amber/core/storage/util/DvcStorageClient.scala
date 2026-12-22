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

import com.google.common.util.concurrent.Striped
import org.apache.texera.amber.core.storage.util.VersionedFileStorageClient.PathOrder
import org.apache.texera.common.config.StorageConfig
import org.apache.texera.service.util.S3StorageClient
import org.eclipse.jgit.api.Git
import org.eclipse.jgit.api.errors.EmptyCommitException
import org.eclipse.jgit.errors.MissingObjectException
import org.eclipse.jgit.lib.{Config, ObjectId, PersonIdent, Repository}
import org.eclipse.jgit.revwalk.{RevCommit, RevWalk}
import org.eclipse.jgit.storage.file.FileBasedConfig
import org.eclipse.jgit.treewalk.TreeWalk
import org.eclipse.jgit.treewalk.filter.PathFilter
import org.eclipse.jgit.util.{FS, SystemReader}

import java.io.File
import java.net.URLDecoder
import java.nio.charset.StandardCharsets.UTF_8
import java.nio.file.StandardCopyOption.{ATOMIC_MOVE, REPLACE_EXISTING}
import java.nio.file.attribute.FileTime
import java.nio.file.{FileAlreadyExistsException, Files, NoSuchFileException, Path, Paths}
import java.time.{Duration, Instant}
import scala.collection.mutable.ListBuffer
import scala.jdk.CollectionConverters._
import scala.jdk.StreamConverters._
import scala.sys.process.{Process, ProcessLogger}
import scala.util.Using

/**
  * Versioned file storage with DVC (https://dvc.org) and Git.
  *
  * A repository is a Git repository with DVC set up in it, in the folder
  * `storage.dvc.repositories-path`. For each file it holds one DVC entry, `files/<path>.dvc`, a
  * small text file with the MD5 and the size of the bytes. The bytes themselves are in the S3
  * bucket `storage.dvc.bucket-name`, under their MD5. A version is a Git commit, a version hash is
  * the commit's id, and the working tree is the staging area.
  *
  * Texera's needs shape how DVC is used here:
  *
  *   - DVC is a command for one person's checkout: it lets one command at a time into a project,
  *     and each reads the entries of all its files. So `dvc add` works in a project of its own for
  *     every upload, and the entry it writes is then moved into the repository. Everything else is
  *     read from the entries, through Git and the bucket.
  *   - `dvc add` leaves a second copy of the bytes in the bucket, which a later commit deletes.
  *   - DVC has no server. Every process that uses this storage needs the `dvc` command, and every
  *     one of them needs the same folder of repositories.
  */
object DvcStorageClient extends S3BucketStorage {

  SystemReader.setInstance(new NoGitSettings(SystemReader.getInstance()))

  /** The branch that holds the versions, and the version hash that names the staged view. */
  private val Branch = "main"

  /** The folder of a repository that holds the entries, apart from Git's and DVC's own files. */
  private val EntriesFolder = "files"
  private val EntrySuffix = ".dvc"

  // Git records an author with each commit; the storage interface has none to give.
  private def author: PersonIdent = new PersonIdent("Texera", "texera@localhost")

  private val VersionHashPattern = "^[0-9a-f]{40}$".r

  /** No upload takes this long, so a second copy older than this is no longer being written. */
  private val SecondCopyAge = Duration.ofHours(1)

  /** What DVC knows of a file: the hash that names its bytes in the bucket, and their number. */
  private case class Entry(md5: String, sizeBytes: Long)

  override protected def bucket: String = StorageConfig.dvcBucketName

  override protected def uploadPrefix(repoName: String): String = s"$repoName/uploads/"

  /** Where DVC keeps the bytes of a repository's files: its "remote". */
  private def remotePrefix(repoName: String): String = s"$repoName/dvc"

  /** The object that holds a file's bytes, as DVC documents the layout of its remotes. */
  private def objectKey(repoName: String, entry: Entry): String =
    s"${remotePrefix(repoName)}/files/md5/${entry.md5.take(2)}/${entry.md5.drop(2)}"

  // ---------------------------------------------------------------------------------------------
  // Entries
  // ---------------------------------------------------------------------------------------------

  /**
    * The path of a file's entry in the repository. DVC refuses names that belong to it or to Git,
    * such as `.git/config` and `a.dvc`, and takes `s3:a` for a place in S3, so the dot and the
    * colon of these are percent-encoded.
    */
  private def entryPath(filePath: String): String = {
    val name = filePath
      .replace("%", "%25")
      .replace(".git", "%2Egit")
      .replace(".dvc", "%2Edvc")
      .replace(":", "%3A")
    s"$EntriesFolder/$name$EntrySuffix"
  }

  /** The path of the file that an entry describes. */
  private def filePath(entryPath: String): String =
    URLDecoder.decode(
      entryPath.stripPrefix(s"$EntriesFolder/").stripSuffix(EntrySuffix).replace("+", "%2B"),
      UTF_8
    )

  private val EntryPattern = """(?s).*?md5: ([0-9a-f]{32})\s+size: (\d+).*""".r

  private def parseEntry(content: Array[Byte]): Entry =
    new String(content, UTF_8) match {
      case EntryPattern(md5, sizeBytes) => Entry(md5, sizeBytes.toLong)
      case other                        => throw new IllegalStateException(s"Not a DVC entry: $other")
    }

  // ---------------------------------------------------------------------------------------------
  // The Git repository
  // ---------------------------------------------------------------------------------------------

  private def repositories: Path = Paths.get(StorageConfig.dvcRepositoriesPath)

  private def repositoryNotFound(repoName: String): VersionedFileStorageException =
    notFound(s"Repository '$repoName'")

  private def folderOf(repoName: String): Path = {
    VersionedFileStorageClient.requireValidRepositoryName(repoName)
    val folder = repositories.resolve(repoName)
    if (Files.isDirectory(folder)) folder else throw repositoryNotFound(repoName)
  }

  private val locks = Striped.lock(64)

  /**
    * Lets one change of a working tree or commit through at a time, for a commit fails if an entry
    * changes while Git reads it. This holds within one process; between two, that commit fails.
    */
  private def changing[T](repoName: String)(change: => T): T = {
    val lock = locks.get(repoName)
    lock.lock()
    try change
    finally lock.unlock()
  }

  private def withGit[T](repoName: String)(use: Git => T): T =
    Using.resource(Git.open(folderOf(repoName).toFile))(use)

  private def withCommit[T](repoName: String, versionHash: String)(
      use: (Repository, RevCommit) => T
  ): T = {
    def missing = notFound(s"Version '$versionHash' of repository '$repoName'")
    withGit(repoName) { git =>
      val repository = git.getRepository
      val id =
        if (versionHash == Branch) repository.resolve(Branch)
        else if (VersionHashPattern.matches(versionHash)) ObjectId.fromString(versionHash)
        else throw missing
      Using.resource(new RevWalk(repository)) { walk =>
        val commit =
          try walk.parseCommit(id)
          catch { case _: MissingObjectException => throw missing }
        use(repository, commit)
      }
    }
  }

  /** The entries of a commit, by file path. */
  private def committedEntries(repoName: String, versionHash: String): Map[String, Entry] =
    withCommit(repoName, versionHash) { (repository, commit) =>
      Using.resource(new TreeWalk(repository)) { walk =>
        walk.addTree(commit.getTree)
        walk.setRecursive(true)
        walk.setFilter(PathFilter.create(EntriesFolder))
        Iterator
          .continually(walk.next())
          .takeWhile(identity)
          .map { _ =>
            val content = walk.getObjectReader.open(walk.getObjectId(0)).getBytes
            filePath(walk.getPathString) -> parseEntry(content)
          }
          .toMap
      }
    }

  /** The entries of the working tree, by file path. */
  private def stagedEntries(repoName: String): Map[String, Entry] = {
    val folder = folderOf(repoName)
    val entries = Files.createDirectories(folder.resolve(EntriesFolder))
    Using.resource(Files.walk(entries)) { paths =>
      paths
        .toScala(Iterator)
        .filter(Files.isRegularFile(_))
        .flatMap(path => readEntry(path).map(filePath(folder.relativize(path).toString) -> _))
        .toMap
    }
  }

  /** An entry of the working tree, None if there is none. */
  private def readEntry(path: Path): Option[Entry] =
    try Some(parseEntry(Files.readAllBytes(path)))
    catch { case _: NoSuchFileException => None }

  /** The content of a file's entry in a commit, None if the commit does not have the file. */
  private def committedEntry(
      repository: Repository,
      commit: RevCommit,
      filePath: String
  ): Option[Array[Byte]] =
    Option(TreeWalk.forPath(repository, entryPath(filePath), commit.getTree))
      .map(Using.resource(_)(walk => repository.open(walk.getObjectId(0)).getBytes))

  /** Where the working tree has a file's entry, or would have it. */
  private def stagedEntry(repoName: String, filePath: String): Path = {
    val entries = folderOf(repoName).resolve(EntriesFolder)
    val entry = folderOf(repoName).resolve(entryPath(filePath)).normalize()
    if (entry.startsWith(entries)) entry
    else throw new VersionedFileStorageException(400, s"'$filePath' leaves the repository")
  }

  /** Puts the entry that `write` writes in place in one step, so nobody reads half of it. */
  private def placeEntry(repoName: String, target: Path)(write: Path => Unit): Unit = {
    val arriving = Files.createTempFile(folderOf(repoName).resolve(".dvc"), "entry-", ".tmp")
    try {
      write(arriving)
      changing(repoName) {
        Files.createDirectories(target.getParent)
        Files.move(arriving, target, ATOMIC_MOVE)
      }
    } finally Files.deleteIfExists(arriving)
  }

  private def removeEntry(repoName: String, target: Path): Unit =
    changing(repoName)(Files.deleteIfExists(target))

  private def entryOf(repoName: String, versionHash: String, path: String): Entry = {
    val entry =
      if (versionHash == Branch) readEntry(stagedEntry(repoName, path))
      else withCommit(repoName, versionHash)(committedEntry(_, _, path)).map(parseEntry)
    entry.getOrElse(throw notFound(s"File '$path' in version '$versionHash' of '$repoName'"))
  }

  // ---------------------------------------------------------------------------------------------
  // DVC
  // ---------------------------------------------------------------------------------------------

  /** Makes `folder` a DVC project that keeps the bytes of its files in the repository's remote. */
  private def writeDvcConfig(folder: Path, repoName: String, coreSettings: String*): Unit = {
    val core = ("remote = storage" +: coreSettings).map(setting => s"    $setting\n").mkString
    Files.writeString(
      Files.createDirectories(folder.resolve(".dvc")).resolve("config"),
      s"[core]\n$core" +
        s"""['remote "storage"']\n    url = s3://$bucket/${remotePrefix(repoName)}\n"""
    )
  }

  private def dvc(folder: Path, arguments: String*): Unit = {
    val none = folder.resolve(".dvc/none").toString
    val environment = Seq(
      "AWS_ENDPOINT_URL" -> StorageConfig.s3Endpoint,
      "AWS_ACCESS_KEY_ID" -> StorageConfig.s3Username,
      "AWS_SECRET_ACCESS_KEY" -> StorageConfig.s3Password,
      "AWS_DEFAULT_REGION" -> StorageConfig.s3Region,
      "DVC_NO_ANALYTICS" -> "true",
      // Neither the settings of the machine nor files outside the project.
      "DVC_GLOBAL_CONFIG_DIR" -> none,
      "DVC_SYSTEM_CONFIG_DIR" -> none,
      "DVC_SITE_CACHE_DIR" -> folder.resolve(".dvc/site").toString
    )
    val output = ListBuffer.empty[String]
    val exitCode =
      Process(StorageConfig.dvcExecutable +: arguments, folder.toFile, environment: _*)
        .!(ProcessLogger(line => output.synchronized(output += line)))
    if (exitCode != 0)
      throw new VersionedFileStorageException(
        500,
        s"dvc ${arguments.head} failed: ${output.mkString("\n")}"
      )
  }

  private def deleteFolder(folder: Path): Unit =
    Using.resource(Files.walk(folder)) { paths =>
      paths.toScala(List).reverse.foreach(Files.deleteIfExists(_))
    }

  private def inTemporaryFolder[T](use: Path => T): T = {
    val folder = Files.createTempDirectory("dvc-")
    try use(folder)
    finally deleteFolder(folder)
  }

  /** `dvc add` reads the object, stores its bytes under their MD5 and writes the entry. */
  override protected def stageObject(
      repoName: String,
      filePath: String,
      uploaded: UploadedObject
  ): Unit = {
    inTemporaryFolder { project =>
      writeDvcConfig(project, repoName, "no_scm = true", "check_update = false")
      val target = stagedEntry(repoName, filePath)
      val name = target.getFileName.toString
      dvc(
        project,
        "add",
        "--to-remote",
        s"--out=${name.stripSuffix(EntrySuffix)}",
        s"s3://$bucket/${uploaded.key}"
      )
      placeEntry(repoName, target)(Files.move(project.resolve(name), _, REPLACE_EXISTING))
    }
    deleteUnreferenced(List(uploaded.key))
  }

  // ---------------------------------------------------------------------------------------------
  // VersionedFileStorageClient
  // ---------------------------------------------------------------------------------------------

  override def healthCheck(): Unit = {
    Files.createDirectories(repositories)
    s3(S3StorageClient.headBucket(bucket))
    inTemporaryFolder(dvc(_, "--version"))
  }

  override protected def requireRepository(repoName: String): Unit = folderOf(repoName)

  override def initRepo(repoName: String): Unit = {
    VersionedFileStorageClient.requireValidRepositoryName(repoName)
    val folder = Files.createDirectories(repositories).resolve(repoName)
    try Files.createDirectory(folder)
    catch {
      case e: FileAlreadyExistsException =>
        throw new VersionedFileStorageException(409, s"Repository '$repoName' already exists", e)
    }
    withRepoRollback(repoName) {
      writeDvcConfig(folder, repoName)
      Files.writeString(folder.resolve(".dvc/.gitignore"), "/tmp\n/*.tmp\n")
      Using.resource(
        Git.init().setInitialBranch(Branch).setDirectory(folder.toFile).call()
      )(commitAll(_, "Create the repository"))
    }
  }

  override def deleteRepo(repoName: String): Unit = {
    // Renamed first, so that no call finds half of a repository.
    val deleted = repositories.resolve(s".deleted-$repoName-${System.nanoTime()}")
    try Files.move(folderOf(repoName), deleted, ATOMIC_MOVE)
    catch { case _: NoSuchFileException => throw repositoryNotFound(repoName) }
    deleteFolder(deleted)
    deleteObjectsOf(repoName)
  }

  override def retrieveRepositorySize(repoName: String): Long =
    committedEntries(repoName, Branch).values.map(_.sizeBytes).sum

  override def retrieveUncommittedObjects(repoName: String): List[Diff] =
    withGit(repoName) { git =>
      val folder = folderOf(repoName)
      val status = git.status().addPath(EntriesFolder).call()
      def diffs(diffType: String, entries: java.util.Set[String]*): Seq[Diff] =
        for {
          path <- entries.flatMap(_.asScala).distinct
          sizeBytes <-
            if (diffType == Diff.Removed) Some(0L)
            else readEntry(folder.resolve(path)).map(_.sizeBytes)
        } yield Diff(filePath(path), "object", diffType, Some(sizeBytes))
      // The second set of each pair is what a commit in progress has already taken up.
      (diffs(Diff.Added, status.getUntracked, status.getAdded) ++
        diffs(Diff.Changed, status.getModified, status.getChanged) ++
        diffs(Diff.Removed, status.getMissing, status.getRemoved)).toList.sortBy(_.path)(PathOrder)
    }

  override def deleteObject(repoName: String, filePath: String): Unit =
    removeEntry(repoName, stagedEntry(repoName, filePath))

  override def resetObjectUploadOrDeletion(repoName: String, filePath: String): Unit = {
    val target = stagedEntry(repoName, filePath)
    withCommit(repoName, Branch)(committedEntry(_, _, filePath)) match {
      case Some(content) =>
        placeEntry(repoName, target) { arriving =>
          Files.write(arriving, content)
          // not an upload, so getStagedObjectMtime must not take the entry's time for one
          Files.setLastModifiedTime(arriving, FileTime.from(Instant.EPOCH))
        }
      case None => removeEntry(repoName, target)
    }
  }

  override def getStagedObjectMtime(repoName: String, filePath: String): Long = {
    entryOf(repoName, Branch, filePath)
    val entry = entryPath(filePath)
    val writtenAt = Files.getLastModifiedTime(stagedEntry(repoName, filePath)).toMillis / 1000
    withGit(repoName) { git =>
      def newestCommit(path: Option[String]): Option[Long] = {
        val log = git.log().setMaxCount(1)
        path.foreach(log.addPath)
        log.call().asScala.headOption.map(_.getCommitTime.toLong)
      }
      // Since the newest version was made, the file was uploaded again or it was not.
      if (newestCommit(None).exists(_ < writtenAt)) writtenAt
      else newestCommit(Some(entry)).getOrElse(writtenAt)
    }
  }

  override def createCommit(repoName: String, commitMessage: String): String = {
    val version =
      try withGit(repoName)(git => changing(repoName)(commitAll(git, commitMessage)))
      catch {
        case e: EmptyCommitException =>
          throw new VersionedFileStorageException(400, s"No changes to commit in '$repoName'", e)
      }
    s3(
      S3StorageClient.deleteObjectsIn(
        bucket,
        s"${remotePrefix(repoName)}/files/md5/", // the files' own objects are in folders below it
        olderThan = Instant.now().minus(SecondCopyAge)
      )
    )
    version
  }

  /** Commits the working tree, and returns the commit's id. */
  private def commitAll(git: Git, message: String): String = {
    git.add().addFilepattern(".").call()
    git
      .commit()
      .setAll(true) // takes up removals too
      .setMessage(message)
      .setAuthor(author)
      .setCommitter(author)
      .setAllowEmpty(false)
      .setSign(false)
      .call()
      .getName
  }

  override def retrieveObjectsOfVersion(
      repoName: String,
      versionHash: String
  ): List[RepositoryFile] = {
    val entries =
      if (versionHash == Branch) stagedEntries(repoName)
      else committedEntries(repoName, versionHash)
    entries.toList
      .map { case (path, entry) => RepositoryFile(path, entry.sizeBytes) }
      .sortBy(_.path)(PathOrder)
  }

  override def getFileSize(repoName: String, versionHash: String, filePath: String): Long =
    entryOf(repoName, versionHash, filePath).sizeBytes

  override def getFileFromRepo(repoName: String, versionHash: String, filePath: String): File = {
    val key = objectKey(repoName, entryOf(repoName, versionHash, filePath))
    toTempFile(s3(S3StorageClient.downloadObject(bucket, key)))
  }

  override def getFilePresignedUrl(
      repoName: String,
      versionHash: String,
      filePath: String
  ): String =
    presign(objectKey(repoName, entryOf(repoName, versionHash, filePath)), filePath)
}

/**
  * What Git learns of this machine, without its Git settings: they could have commits signed, or
  * files ignored. A repository's own settings still apply.
  */
private class NoGitSettings(system: SystemReader) extends SystemReader {
  private def none(parent: Config, fs: FS): FileBasedConfig =
    new FileBasedConfig(parent, null, fs) {
      override def load(): Unit = ()
      override def isOutdated: Boolean = false
    }

  override def openUserConfig(parent: Config, fs: FS): FileBasedConfig = none(parent, fs)
  override def openSystemConfig(parent: Config, fs: FS): FileBasedConfig = none(parent, fs)

  override def openJGitConfig(parent: Config, fs: FS): FileBasedConfig =
    system.openJGitConfig(parent, fs)
  override def getHostname: String = system.getHostname
  override def getenv(variable: String): String = system.getenv(variable)
  override def getProperty(key: String): String = system.getProperty(key)
  override def getCurrentTime: Long = system.getCurrentTime
  override def getTimezone(when: Long): Int = system.getTimezone(when)
}
