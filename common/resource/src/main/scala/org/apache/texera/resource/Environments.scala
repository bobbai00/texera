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
package org.apache.texera.resource

import org.apache.texera.common.python.{
  BuildPlace,
  BuiltinEnvironment,
  BuiltinEnvironments,
  PythonRequirements,
  PythonRuntime
}
import org.apache.texera.dao.SqlServer
import org.apache.texera.dao.jooq.generated.Tables.{
  ENVIRONMENT,
  ENVIRONMENT_BUILD,
  ENVIRONMENT_VERSION,
  RESOURCE,
  SITE_SETTINGS
}
import org.apache.texera.dao.jooq.generated.enums.{EnvironmentHardwareEnum, ResourceKindEnum}
import org.apache.texera.dao.jooq.generated.tables.records.{
  EnvironmentBuildRecord,
  EnvironmentRecord,
  EnvironmentVersionRecord,
  ResourceRecord
}
import org.jooq.DSLContext
import org.jooq.impl.DSL

import scala.collection.mutable
import scala.jdk.CollectionConverters._

/**
  * Environments, the resources an operator's Python runs in: making them and their versions,
  * asking for their builds, and the environments that come with Texera.
  *
  * A version adds requirements to the version it is based on, down to a version of Default,
  * which is based on none and brings Python. A version never changes. Each is built once for
  * each Python runtime (pyamber's own packages, [[PythonRuntime]]), hardware and processor, and
  * each build stacks on the build of its base for the same three, so a build holds only what its
  * version adds. Making a version asks for its builds: the database is the queue, which the
  * Computing Unit Managing Service's builder takes them from.
  */
object Environments {

  /** What a new environment or version is based on: an environment and its version; None, its newest. */
  final case class Base(rid: Integer, vno: Option[Integer])

  /** What [[syncBuiltins]] did: the keys of the environments it made or added a version to, and of those it left out. */
  final case class Synced(changed: Seq[String], skipped: Seq[String])

  /** The most versions a chain holds, from a version down to Default's: the builds one stacks. */
  val MaxChainLength = 8

  /** The site setting that lists, by key, the built-in environments an administrator removed. */
  val RemovedBuiltinsSetting = "environments.removed_builtins"

  // The lock that keeps two services that start at once from making the built-ins twice.
  private val SyncLock = java.lang.Long.valueOf(0x7465786572610001L)
  private val PythonVersion = "[0-9]{1,2}\\.[0-9]{1,3}(?:\\.[0-9]{1,3})?".r

  private val E = ENVIRONMENT
  private val V = ENVIRONMENT_VERSION
  private val B = ENVIRONMENT_BUILD

  // --- Making ---

  /**
    * Makes an environment that `uid` owns, private to them, with its first version and the
    * builds that version asks for.
    *
    * @param base what it is based on, which `uid` must be able to read; None for the newest
    *             version of Default
    * @return its rid
    */
  def create(
      ctx: DSLContext,
      uid: Integer,
      name: String,
      description: Option[String],
      base: Option[Base],
      requirements: Seq[String],
      gpu: Boolean,
      createdIn: Option[Integer] = None,
      project: Option[Integer] = None
  ): Either[Refusal, Integer] =
    atomically(ctx) { tx =>
      for {
        lines <- canonical(requirements)
        on <- base match {
          case Some(asked) => baseVersion(tx, uid, asked, of = None)
          case None =>
            newestOfBuiltin(tx, BuiltinEnvironments.Default)
              .toRight(Refusal.Conflict("Default is not there yet, so nothing can be based on it."))
        }
        _ <- Either.cond(
          !nameTaken(tx, uid, name, except = None),
          (),
          Refusal.Conflict(s"You already have an environment called ${quoted(name)}.")
        )
        rid <- Resources.tryCreate(
          tx,
          ResourceKindEnum.ENVIRONMENT,
          name,
          uid,
          description,
          createdIn = createdIn,
          project = project
        )
      } yield {
        tx.insertInto(E).set(E.ENVID, rid).execute()
        requestBuilds(tx, insertVersion(tx, rid, Some(on.getEvid), None, lines, gpu, Some(uid)))
        rid
      }
    }

  /**
    * Adds a version to environment `rid`, which the caller has checked `uid` may write in, and
    * asks for its builds. What is left out is what its newest version has, except the base,
    * which moves to the newest version of the environment the newest version is based on.
    *
    * @param python the Python a version of Default brings; refused for any other environment
    */
  def addVersion(
      ctx: DSLContext,
      uid: Integer,
      rid: Integer,
      base: Option[Base],
      requirements: Option[Seq[String]],
      gpu: Option[Boolean],
      python: Option[String]
  ): Either[Refusal, EnvironmentVersionRecord] =
    atomically(ctx) { tx =>
      for {
        resource <-
          Resources
            .find(tx, rid)
            .filter(_.getKind == ResourceKindEnum.ENVIRONMENT)
            .toRight(Refusal.NotFound(s"No environment $rid."))
        latest <- newest(tx, rid)
          .toRight(Refusal.NotFound(s"The environment ${quoted(resource.getName)} has no version."))
        isDefault = latest.getBaseEvid == null
        on <-
          if (isDefault)
            Either.cond(
              base.isEmpty,
              None,
              Refusal.BadRequest("Default is based on no environment: it brings Python itself.")
            )
          else
            base
              .map(asked => baseVersion(tx, uid, asked, of = Some(rid)))
              .getOrElse(movedBase(tx, uid, latest))
              .map(Some(_))
        runs <-
          if (isDefault) python.map(validPython).getOrElse(Right(latest.getPython)).map(Some(_))
          else
            Either.cond(
              python.isEmpty,
              None,
              Refusal.BadRequest(
                "Only a version of Default names its Python: every other version runs the " +
                  "Python of the Default it is based on."
              )
            )
        lines <- requirements.map(canonical).getOrElse(Right(latest.getRequirements.toSeq))
        builtForGpu = gpu.getOrElse(latest.getGpu.booleanValue)
        _ <- Either.cond(
          !sameAs(latest, on.map(_.getEvid), runs, lines, builtForGpu),
          (),
          Refusal.Conflict(
            s"Version ${latest.getVno} of ${quoted(resource.getName)} already has this, so a new " +
              "version would change nothing."
          )
        )
      } yield {
        val version = insertVersion(tx, rid, on.map(_.getEvid), runs, lines, builtForGpu, Some(uid))
        requestBuilds(tx, version)
        version
      }
    }

  /**
    * Deletes environment `rid`, which the caller has checked `uid` owns, with its versions and
    * their builds. Refused for Default, and for an environment others are based on: what they
    * hold must stay whole. A built-in environment an administrator removes stays removed.
    */
  def delete(ctx: DSLContext, rid: Integer): Either[Refusal, Unit] =
    atomically(ctx) { tx =>
      val resource = Resources.find(tx, rid)
      val key = builtinKeys(tx, Seq(rid)).get(rid)
      val dependents = dependentsOf(tx, rid)
      for {
        found <-
          resource
            .filter(_.getKind == ResourceKindEnum.ENVIRONMENT)
            .toRight(Refusal.NotFound(s"No environment $rid."))
        _ <- Either.cond(
          !key.contains(BuiltinEnvironments.Default),
          (),
          Refusal.Conflict("Default cannot be removed: every environment is based on it.")
        )
        _ <- Either.cond(
          dependents == 0,
          (),
          Refusal.Conflict(
            s"${counted(dependents, "version")} of other environments " +
              (if (dependents == 1) "is" else "are") +
              s" based on ${quoted(found.getName)}, so it cannot be removed while they are."
          )
        )
      } yield {
        key.foreach(recordRemoved(tx, _))
        Resources.delete(tx, rid)
      }
    }

  /** Whether `owner` has an environment called `name`, other than `except`. */
  def nameTaken(ctx: DSLContext, owner: Integer, name: String, except: Option[Integer]): Boolean =
    ctx.fetchExists(
      ctx
        .selectOne()
        .from(RESOURCE)
        .where(RESOURCE.KIND.eq(ResourceKindEnum.ENVIRONMENT))
        .and(RESOURCE.OWNER_UID.eq(owner))
        .and(RESOURCE.NAME.eq(Option(name).map(_.trim).getOrElse("")))
        .and(except.map(RESOURCE.RID.ne(_)).getOrElse(DSL.noCondition()))
    )

  // --- Builds ---

  /** The hardware a version is built for: CPUs, and GPUs too when it is marked gpu. */
  def hardwareOf(version: EnvironmentVersionRecord): Seq[EnvironmentHardwareEnum] =
    EnvironmentHardwareEnum.CPU +:
      (if (version.getGpu.booleanValue) Seq(EnvironmentHardwareEnum.GPU) else Nil)

  /**
    * Asks for the builds of `version` for a runtime and a processor, this Texera's unless named:
    * one for each hardware it is built for. A build that is there already is left as it is.
    */
  def requestBuilds(
      ctx: DSLContext,
      version: EnvironmentVersionRecord,
      runtime: String = PythonRuntime.digest,
      arch: String = PythonRuntime.arch
  ): Seq[EnvironmentBuildRecord] =
    hardwareOf(version).map(build(ctx, version.getEvid, _, runtime, arch))

  /**
    * The build of version `evid` for `hardware`, `runtime` and `arch`, asked for when it is not
    * there: PENDING, stacked on the build of its base for the same three, asked for too. A GPU
    * build stacks on GPU builds all the way down, so a version based on one with torch gets the
    * CUDA build of torch whether or not that one is marked gpu.
    */
  def build(
      ctx: DSLContext,
      evid: Integer,
      hardware: EnvironmentHardwareEnum,
      runtime: String,
      arch: String
  ): EnvironmentBuildRecord =
    findBuild(ctx, evid, hardware, runtime, arch).getOrElse {
      val version = ctx.selectFrom(V).where(V.EVID.eq(evid)).fetchOne()
      val base = Option(version.getBaseEvid).map(build(ctx, _, hardware, runtime, arch))
      ctx
        .insertInto(B)
        .set(B.EVID, evid)
        .set(B.RUNTIME_DIGEST, runtime)
        .set(B.HARDWARE, hardware)
        .set(B.ARCH, arch)
        .set(B.BASE_BID, base.map(_.getBid).orNull)
        .set(B.BUILD_KEY, buildKey(version, runtime, hardware, arch, base.map(_.getBuildKey)))
        // Another request that asked for the same build at once made it.
        .onConflictDoNothing()
        .execute()
      findBuild(ctx, evid, hardware, runtime, arch).get
    }

  /**
    * What names a build and its archive: a hash of what it is made from, which is known before
    * it is built. A build that stacks on another names it, so a change anywhere under a version
    * changes the names of the builds above it. Its folder is named by its place ([[placeOf]]),
    * which ends with the start of the key.
    */
  def buildKey(
      version: EnvironmentVersionRecord,
      runtime: String,
      hardware: EnvironmentHardwareEnum,
      arch: String,
      base: Option[String]
  ): String =
    PythonRequirements.digest(
      Seq(
        "texera-environment-build 1",
        s"version ${version.getEvid}",
        s"python ${Option(version.getPython).getOrElse("")}",
        s"requirements ${PythonRequirements.digest(version.getRequirements.toSeq)}",
        s"runtime $runtime",
        s"hardware ${hardware.getLiteral}",
        s"arch $arch",
        s"base ${base.getOrElse("")}"
      )
    )

  /**
    * Where `build`, a build of `version`, is under the folder of environments in the file
    * space: under its environment and its version ([[BuildPlace]]). It is known before the
    * build is made: the builder makes it there, and a computing unit runs it there.
    */
  def placeOf(version: EnvironmentVersionRecord, build: EnvironmentBuildRecord): String = {
    require(
      version.getEvid == build.getEvid,
      s"Build ${build.getBid} is not a build of version ${version.getEvid}."
    )
    BuildPlace.of(
      version.getEnvid,
      version.getVno,
      build.getHardware.getLiteral,
      build.getArch,
      build.getBuildKey.trim
    )
  }

  /** Where `build` is under the folder of environments in the file space. */
  def placeOf(ctx: DSLContext, build: EnvironmentBuildRecord): String =
    placeOf(ctx.selectFrom(V).where(V.EVID.eq(build.getEvid)).fetchOne(), build)

  /** Build `top` and the builds under it, one on another, down to a build of Default. */
  def buildChain(ctx: DSLContext, top: EnvironmentBuildRecord): Seq[EnvironmentBuildRecord] =
    Iterator
      .iterate(Option(top))(
        _.flatMap(build =>
          Option(build.getBaseBid).map(bid => ctx.selectFrom(B).where(B.BID.eq(bid)).fetchOne())
        )
      )
      .takeWhile(_.isDefined)
      .take(MaxChainLength + 1)
      .flatten
      .toSeq

  /** Whether `build` is one this Texera runs: for its runtime and its processor. */
  def isCurrent(build: EnvironmentBuildRecord): Boolean =
    build.getRuntimeDigest == PythonRuntime.digest && build.getArch == PythonRuntime.arch

  def findBuild(
      ctx: DSLContext,
      evid: Integer,
      hardware: EnvironmentHardwareEnum,
      runtime: String,
      arch: String
  ): Option[EnvironmentBuildRecord] =
    Option(
      ctx
        .selectFrom(B)
        .where(B.EVID.eq(evid))
        .and(B.HARDWARE.eq(hardware))
        .and(B.RUNTIME_DIGEST.eq(runtime))
        .and(B.ARCH.eq(arch))
        .fetchOne()
    )

  /** The builds of each version, this Texera's first, then CPU before GPU, then newest first. */
  def buildsOf(ctx: DSLContext, evids: Seq[Integer]): Map[Integer, Seq[EnvironmentBuildRecord]] =
    if (evids.isEmpty) Map.empty
    else
      ctx
        .selectFrom(B)
        .where(B.EVID.in(evids.asJava))
        .fetch()
        .asScala
        .toSeq
        .sortBy(build =>
          (
            !isCurrent(build),
            build.getHardware.ordinal,
            -build.getCreatedAt.getTime,
            -build.getBid.intValue
          )
        )
        .groupBy(_.getEvid)

  // --- Reading ---

  def newest(ctx: DSLContext, envid: Integer): Option[EnvironmentVersionRecord] =
    Option(ctx.selectFrom(V).where(V.ENVID.eq(envid)).orderBy(V.VNO.desc()).limit(1).fetchOne())

  /** The newest version of each environment. */
  def newestOf(ctx: DSLContext, envids: Seq[Integer]): Map[Integer, EnvironmentVersionRecord] =
    if (envids.isEmpty) Map.empty
    else {
      val other = V.as("other")
      ctx
        .selectFrom(V)
        .where(V.ENVID.in(envids.asJava))
        .and(V.VNO.eq(DSL.select(DSL.max(other.VNO)).from(other).where(other.ENVID.eq(V.ENVID))))
        .fetch()
        .asScala
        .map(version => version.getEnvid -> version)
        .toMap
    }

  def find(ctx: DSLContext, envid: Integer, vno: Integer): Option[EnvironmentVersionRecord] =
    Option(ctx.selectFrom(V).where(V.ENVID.eq(envid)).and(V.VNO.eq(vno)).fetchOne())

  /** The versions of environment `envid`, newest first. */
  def versions(ctx: DSLContext, envid: Integer): Seq[EnvironmentVersionRecord] =
    ctx.selectFrom(V).where(V.ENVID.eq(envid)).orderBy(V.VNO.desc()).fetch().asScala.toSeq

  def versionsById(ctx: DSLContext, evids: Seq[Integer]): Map[Integer, EnvironmentVersionRecord] =
    if (evids.isEmpty) Map.empty
    else
      ctx
        .selectFrom(V)
        .where(V.EVID.in(evids.asJava))
        .fetch()
        .asScala
        .map(version => version.getEvid -> version)
        .toMap

  /** Version `evid` and the versions under it, one on another, down to a version of Default. */
  def chain(ctx: DSLContext, evid: Integer): Seq[EnvironmentVersionRecord] =
    chainsOf(ctx, Seq(evid)).getOrElse(evid, Seq.empty)

  /**
    * The chain of each version ([[chain]]), read a level at a time: as many queries as the
    * longest chain is long, however many versions there are.
    */
  def chainsOf(
      ctx: DSLContext,
      evids: Seq[Integer]
  ): Map[Integer, Seq[EnvironmentVersionRecord]] = {
    val known = mutable.Map.empty[Integer, EnvironmentVersionRecord]
    var wanted = evids.distinct
    var level = 0
    while (wanted.nonEmpty && level <= MaxChainLength) {
      val found = versionsById(ctx, wanted)
      known ++= found
      wanted =
        found.values.flatMap(v => Option(v.getBaseEvid)).filterNot(known.contains).toSeq.distinct
      level += 1
    }
    evids.map { evid =>
      evid -> Iterator
        .iterate(known.get(evid))(_.flatMap(v => Option(v.getBaseEvid).flatMap(known.get)))
        .takeWhile(_.isDefined)
        .take(MaxChainLength + 1)
        .flatten
        .toSeq
    }.toMap
  }

  /** The Python a chain runs: the one its version of Default brings. */
  def pythonOf(chain: Seq[EnvironmentVersionRecord]): String =
    chain.lastOption.map(_.getPython).orNull

  /** The key of each environment that comes with Texera. */
  def builtinKeys(ctx: DSLContext, envids: Seq[Integer]): Map[Integer, String] =
    if (envids.isEmpty) Map.empty
    else
      ctx
        .select(E.ENVID, E.BUILTIN_KEY)
        .from(E)
        .where(E.ENVID.in(envids.asJava))
        .and(E.BUILTIN_KEY.isNotNull)
        .fetch()
        .asScala
        .map(row => row.value1() -> row.value2())
        .toMap

  def builtin(ctx: DSLContext, key: String): Option[EnvironmentRecord] =
    Option(ctx.selectFrom(E).where(E.BUILTIN_KEY.eq(key)).fetchOne())

  def newestOfBuiltin(ctx: DSLContext, key: String): Option[EnvironmentVersionRecord] =
    builtin(ctx, key).flatMap(environment => newest(ctx, environment.getEnvid))

  /**
    * The environment `uid` means by `name`, as an operator names one: their own of that name,
    * else a built-in one, else one shared with them, the newest made first.
    */
  def named(ctx: DSLContext, uid: Integer, name: String): Option[ResourceRecord] = {
    val r = ResourceAccess.R
    ResourceAccess
      .list(
        ctx,
        uid,
        where = r.KIND
          .eq(ResourceKindEnum.ENVIRONMENT)
          .and(r.NAME.eq(name))
          .and(r.OWNER_UID.eq(SystemAccount.Uid).or(ResourceAccess.reachable(uid))),
        withPublic = true
      )
      .map(_._1)
      .sortBy(resource =>
        if (resource.getOwnerUid == uid) 0
        else if (SystemAccount.owns(resource.getOwnerUid)) 1
        else 2
      )
      .headOption
  }

  // --- The environments that come with Texera ---

  /** The built-in environments an administrator removed, by key, which [[syncBuiltins]] leaves out. */
  def removedBuiltins(ctx: DSLContext): Set[String] =
    Option(
      ctx
        .select(SITE_SETTINGS.VALUE)
        .from(SITE_SETTINGS)
        .where(SITE_SETTINGS.KEY.eq(RemovedBuiltinsSetting))
        .fetchOne(SITE_SETTINGS.VALUE)
    ).map(_.split(',').map(_.trim).filter(_.nonEmpty).toSet).getOrElse(Set.empty)

  /**
    * Makes the environments that come with Texera, as amber/environments lists them, owned by the
    * system account and public, and asks for the builds of their newest versions for this
    * runtime and processor. One that is not there is made; one whose list changed since a version
    * was last made from it, or whose base got a version now, gets a version from its list. A
    * version an administrator added stays until then, and an environment an administrator
    * removed stays removed, as does one whose base was removed.
    */
  def syncBuiltins(
      ctx: DSLContext,
      builtins: Seq[BuiltinEnvironment] = BuiltinEnvironments.all
  ): Synced =
    atomically(ctx) { tx =>
      tx.fetch("SELECT pg_advisory_xact_lock(?)", SyncLock)
      val removed = removedBuiltins(tx)
      val changed = mutable.LinkedHashSet.empty[String]
      val skipped = mutable.ArrayBuffer.empty[String]
      for (wanted <- builtins) {
        val base = wanted.base.map(key => newestOfBuiltin(tx, key))
        if (removed.contains(wanted.key) || base.exists(_.isEmpty)) skipped += wanted.key
        else {
          val on = base.flatten.map(_.getEvid)
          val digest = digestOf(wanted)
          val description = Option(wanted.description).filter(_.nonEmpty)
          val envid = builtin(tx, wanted.key) match {
            case None =>
              val rid = Resources
                .tryCreate(
                  tx,
                  ResourceKindEnum.ENVIRONMENT,
                  wanted.name,
                  SystemAccount.Uid,
                  description,
                  isPublic = true
                )
                .fold(refusal => throw new Refused(refusal), identity)
              tx.insertInto(E)
                .set(E.ENVID, rid)
                .set(E.BUILTIN_KEY, wanted.key)
                .set(E.BUILTIN_DIGEST, digest)
                .execute()
              insertVersion(tx, rid, on, wanted.python, wanted.requirements, wanted.gpu, None)
              changed += wanted.key
              rid
            case Some(environment) =>
              val id = environment.getEnvid
              val moved = wanted.base.exists(changed.contains)
              if (environment.getBuiltinDigest != digest || moved) {
                val latest = newest(tx, id)
                if (!latest.exists(sameAs(_, on, wanted.python, wanted.requirements, wanted.gpu)))
                  insertVersion(tx, id, on, wanted.python, wanted.requirements, wanted.gpu, None)
                tx.update(E).set(E.BUILTIN_DIGEST, digest).where(E.ENVID.eq(id)).execute()
                changed += wanted.key
              }
              // Its name and words are the release's.
              Resources
                .tryUpdate(tx, id, name = Some(wanted.name), description = Some(description))
                .foreach(refusal => throw new Refused(refusal))
              id
          }
          newest(tx, envid).foreach(requestBuilds(tx, _))
        }
      }
      Right(Synced(changed.toSeq, skipped.toSeq))
    }.fold(refusal => throw new IllegalStateException(refusal.message), identity)

  /** What a built-in environment's list asks for, as its digest: what a release changes. */
  private def digestOf(builtin: BuiltinEnvironment): String =
    PythonRequirements.digest(
      Seq(
        s"base ${builtin.base.getOrElse("")}",
        s"python ${builtin.python.getOrElse("")}",
        s"gpu ${builtin.gpu}"
      ) ++ builtin.requirements
    )

  private def recordRemoved(ctx: DSLContext, key: String): Unit = {
    val value = (removedBuiltins(ctx) + key).toSeq.sorted.mkString(",")
    val now = new java.sql.Timestamp(System.currentTimeMillis())
    ctx
      .insertInto(SITE_SETTINGS)
      .set(SITE_SETTINGS.KEY, RemovedBuiltinsSetting)
      .set(SITE_SETTINGS.VALUE, value)
      .set(SITE_SETTINGS.UPDATED_AT, now)
      .onConflict(SITE_SETTINGS.KEY)
      .doUpdate()
      .set(SITE_SETTINGS.VALUE, value)
      .set(SITE_SETTINGS.UPDATED_AT, now)
      .execute()
  }

  // --- What a version is based on ---

  /**
    * The version `asked` names, as the base of a new version of environment `of` (None for a
    * new environment): `uid` must be able to read its environment, which is not `of` and is not
    * based on `of`, and the chain under it leaves room for one more.
    */
  private def baseVersion(
      ctx: DSLContext,
      uid: Integer,
      asked: Base,
      of: Option[Integer]
  ): Either[Refusal, EnvironmentVersionRecord] =
    for {
      found <- ResourceAccess.check(ctx, asked.rid, uid, AccessLevel.Read)
      resource = found._1
      _ <- Either.cond(
        resource.getKind == ResourceKindEnum.ENVIRONMENT,
        (),
        Refusal.NotFound(s"No environment ${asked.rid}.")
      )
      _ <- Either.cond(
        !of.contains(asked.rid),
        (),
        Refusal.BadRequest("An environment is not based on itself.")
      )
      version <-
        asked.vno
          .map(find(ctx, asked.rid, _))
          .getOrElse(newest(ctx, asked.rid))
          .toRight(
            Refusal.NotFound(
              s"The environment ${quoted(resource.getName)} has no version${asked.vno.map(" " + _).getOrElse("")}."
            )
          )
      under = chain(ctx, version.getEvid)
      _ <- Either.cond(
        !of.exists(envid => under.exists(_.getEnvid == envid)),
        (),
        Refusal.BadRequest(
          s"${quoted(resource.getName)} is based on this environment, so this environment " +
            "cannot be based on it."
        )
      )
      _ <- Either.cond(
        under.size < MaxChainLength,
        (),
        Refusal.BadRequest(
          s"An environment is based on at most ${MaxChainLength - 1} others, one on another; " +
            s"version ${version.getVno} of ${quoted(resource.getName)} is already based on ${under.size - 1}."
        )
      )
    } yield version

  /** The newest version of the environment `latest` is based on, which `uid` must still read. */
  private def movedBase(
      ctx: DSLContext,
      uid: Integer,
      latest: EnvironmentVersionRecord
  ): Either[Refusal, EnvironmentVersionRecord] = {
    val envid = ctx.select(V.ENVID).from(V).where(V.EVID.eq(latest.getBaseEvid)).fetchOne(V.ENVID)
    baseVersion(ctx, uid, Base(envid, None), of = Some(latest.getEnvid))
  }

  // --- Helpers ---

  private def insertVersion(
      ctx: DSLContext,
      envid: Integer,
      base: Option[Integer],
      python: Option[String],
      requirements: Seq[String],
      gpu: Boolean,
      creator: Option[Integer]
  ): EnvironmentVersionRecord =
    ctx
      .insertInto(V)
      .set(V.ENVID, envid)
      .set(V.VNO, Versions.next(ctx, envid, V.ENVID, V.VNO))
      .set(V.BASE_EVID, base.orNull)
      .set(V.PYTHON, python.orNull)
      .set(V.REQUIREMENTS, requirements.toArray)
      .set(V.GPU, java.lang.Boolean.valueOf(gpu))
      .set(V.CREATOR_UID, creator.orNull)
      .returning()
      .fetchOne()

  private def sameAs(
      version: EnvironmentVersionRecord,
      base: Option[Integer],
      python: Option[String],
      requirements: Seq[String],
      gpu: Boolean
  ): Boolean =
    Option(version.getBaseEvid) == base && Option(version.getPython) == python &&
      version.getRequirements.toSeq == requirements && version.getGpu.booleanValue == gpu

  /** How many versions of other environments are based on a version of `envid`. */
  private def dependentsOf(ctx: DSLContext, envid: Integer): Int = {
    val base = V.as("base")
    ctx.fetchCount(
      ctx
        .selectOne()
        .from(V)
        .join(base)
        .on(base.EVID.eq(V.BASE_EVID))
        .where(base.ENVID.eq(envid))
        .and(V.ENVID.ne(envid))
    )
  }

  private def canonical(requirements: Seq[String]): Either[Refusal, Seq[String]] =
    PythonRequirements.canonicalLines(requirements).left.map(Refusal.BadRequest)

  private def validPython(asked: String): Either[Refusal, String] = {
    val trimmed = Option(asked).map(_.trim).getOrElse("")
    Either.cond(
      PythonVersion.matches(trimmed),
      trimmed,
      Refusal.BadRequest(
        s"${quoted(trimmed)} is not a Python version: name one as uv does, such as 3.12 or 3.12.11."
      )
    )
  }

  private def quoted(text: String): String = "\"" + Option(text).map(_.trim).getOrElse("") + "\""

  private def counted(count: Int, noun: String): String =
    if (count == 1) s"1 $noun" else s"$count ${noun}s"

  /** A refusal carried out of a transaction, which it rolls back. */
  private final class Refused(val refusal: Refusal) extends RuntimeException(refusal.message)

  /** `body` in one transaction, rolled back when it refuses. */
  private def atomically[T](
      ctx: DSLContext
  )(body: DSLContext => Either[Refusal, T]): Either[Refusal, T] =
    try Right(
      SqlServer.withTransaction(ctx)(tx =>
        body(tx).fold(refusal => throw new Refused(refusal), identity)
      )
    )
    catch { case refused: Refused => Left(refused.refusal) }
}
