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

package org.apache.texera.catalog

import com.fasterxml.jackson.databind.ObjectMapper
import org.apache.texera.catalog.external.Repository
import org.apache.texera.dao.SqlServer
import org.apache.texera.dao.jooq.generated.Tables.{EXTERNAL_RESOURCE, RESOURCE, USER}
import org.apache.texera.dao.jooq.generated.enums.{ExternalProviderEnum, ResourceKindEnum}
import org.apache.texera.resource.Resources
import org.jooq.impl.DSL
import org.jooq.{DSLContext, Field, JSONB}

import java.nio.ByteBuffer
import java.nio.charset.{CharacterCodingException, CodingErrorAction, StandardCharsets}
import java.util.Locale
import scala.jdk.CollectionConverters._

/**
  * The external resources: what is kept outside Texera, such as a public repository on GitHub,
  * as a resource of the kind EXTERNAL_RESOURCE pinned at one revision. Its own row says where it
  * is kept, the revision, and the files there; its name and description are its resource row's.
  *
  * Access is the caller's to check ([[Catalog.require]]): nothing here asks who is calling,
  * except where a method takes the caller to make them the owner.
  */
object ExternalResources {

  /** The most of a file that is read as text at once: 256 KiB. */
  val MostText: Int = 256 * 1024

  /** Why a file longer than [[MostText]] is not read. */
  val tooLong: String = s"It is longer than ${MostText / 1024} KiB, the most that is read at once."

  /** An external resource's own row, with how many files it holds instead of the files. */
  final case class Pin(
      provider: ExternalProviderEnum,
      url: String,
      revision: String,
      ref: Option[String],
      fileCount: Int,
      truncated: Boolean
  )

  private val json = new ObjectMapper()

  private val fileCount: Field[Integer] =
    DSL.field("jsonb_array_length({0})", classOf[Integer], EXTERNAL_RESOURCE.FILES)

  /**
    * The external resource `owner` owns of the repository at `url`: the same address, whatever
    * the case of its letters, since GitHub's names are the same in either case.
    */
  def owned(ctx: DSLContext, owner: Integer, url: String): Option[Integer] =
    Option(
      ctx
        .select(EXTERNAL_RESOURCE.RID)
        .from(EXTERNAL_RESOURCE)
        .join(RESOURCE)
        .on(RESOURCE.RID.eq(EXTERNAL_RESOURCE.RID))
        .where(RESOURCE.OWNER_UID.eq(owner))
        .and(DSL.lower(EXTERNAL_RESOURCE.URL).eq(url.toLowerCase(Locale.ROOT)))
        .orderBy(EXTERNAL_RESOURCE.RID.asc())
        .limit(1)
        .fetchOne()
    ).map(_.value1())

  /**
    * Adds `repository` as an external resource that `owner` owns, made in the conversation
    * `createdIn` and put in the project `project` if they are given (see [[Resources.create]]),
    * or finds the one `owner` already has of it, which stays where it is.
    *
    * @return its rid, and whether it was added now
    */
  def add(
      ctx: DSLContext,
      owner: Integer,
      provider: ExternalProviderEnum,
      repository: Repository,
      createdIn: Option[Integer],
      project: Option[Integer] = None
  ): (Integer, Boolean) =
    SqlServer.withTransaction(ctx) { tx =>
      // Two adds by one person wait here for each other, so that each repository is added once.
      tx.select(USER.UID).from(USER).where(USER.UID.eq(owner)).forNoKeyUpdate().execute()
      owned(tx, owner, repository.url) match {
        case Some(rid) => (rid, false)
        case None =>
          val rid = Resources.create(
            tx,
            ResourceKindEnum.EXTERNAL_RESOURCE,
            repository.name,
            owner,
            description = repository.description,
            createdIn = createdIn,
            project = project
          )
          val files = json.createArrayNode()
          repository.files.foreach(file =>
            files.addObject().put("path", file.path).put("size", file.size)
          )
          tx.insertInto(EXTERNAL_RESOURCE)
            .set(EXTERNAL_RESOURCE.RID, rid)
            .set(EXTERNAL_RESOURCE.PROVIDER, provider)
            .set(EXTERNAL_RESOURCE.URL, repository.url)
            .set(EXTERNAL_RESOURCE.REVISION, repository.revision)
            .set(EXTERNAL_RESOURCE.REF, repository.ref.orNull)
            .set(EXTERNAL_RESOURCE.FILES, JSONB.jsonb(json.writeValueAsString(files)))
            .set(EXTERNAL_RESOURCE.TRUNCATED, java.lang.Boolean.valueOf(repository.truncated))
            .execute()
          (rid, true)
      }
    }

  /** The own rows of these external resources, by rid. A rid of another kind is left out. */
  def pins(ctx: DSLContext, rids: Seq[Integer]): Map[Integer, Pin] =
    if (rids.isEmpty) Map.empty
    else
      ctx
        .select(
          EXTERNAL_RESOURCE.RID,
          EXTERNAL_RESOURCE.PROVIDER,
          EXTERNAL_RESOURCE.URL,
          EXTERNAL_RESOURCE.REVISION,
          EXTERNAL_RESOURCE.REF,
          fileCount,
          EXTERNAL_RESOURCE.TRUNCATED
        )
        .from(EXTERNAL_RESOURCE)
        .where(EXTERNAL_RESOURCE.RID.in(rids.asJava))
        .fetch()
        .asScala
        .map(row =>
          row.value1() -> Pin(
            row.value2(),
            row.value3(),
            row.value4(),
            Option(row.value5()),
            row.value6().intValue,
            row.value7().booleanValue
          )
        )
        .toMap

  /** The files of external resource `rid` at its revision, in the order of their paths. */
  def files(ctx: DSLContext, rid: Integer): Seq[Repository.File] =
    Option(
      ctx
        .select(EXTERNAL_RESOURCE.FILES)
        .from(EXTERNAL_RESOURCE)
        .where(EXTERNAL_RESOURCE.RID.eq(rid))
        .fetchOne()
    ).toSeq.flatMap(row =>
      json
        .readTree(row.value1().data())
        .elements()
        .asScala
        .map(file => Repository.File(file.path("path").asText(), file.path("size").asLong()))
    )

  /** The file at `path` among those of external resource `rid`; None when it has none there. */
  def file(ctx: DSLContext, rid: Integer, path: String): Option[Repository.File] =
    Option(
      ctx
        .select(
          DSL.field(
            "(select cast(f ->> 'size' as bigint) from jsonb_array_elements({0}) as f " +
              "where f ->> 'path' = {1} limit 1)",
            classOf[java.lang.Long],
            EXTERNAL_RESOURCE.FILES,
            DSL.value(path)
          )
        )
        .from(EXTERNAL_RESOURCE)
        .where(EXTERNAL_RESOURCE.RID.eq(rid))
        .fetchOne()
    ).flatMap(row => Option(row.value1())).map(size => Repository.File(path, size.longValue))

  /**
    * The text of a file whose first bytes are `bytes`, or why it is not read as text: it is
    * longer than [[MostText]], holds a NUL byte as a binary file does, or is not UTF-8.
    */
  def text(bytes: Array[Byte]): Either[String, String] =
    if (bytes.length > MostText) Left(tooLong)
    else if (bytes.contains(0.toByte))
      Left("It is not text: it holds a NUL byte, as a binary file does.")
    else
      try Right(
        StandardCharsets.UTF_8
          .newDecoder()
          .onMalformedInput(CodingErrorAction.REPORT)
          .onUnmappableCharacter(CodingErrorAction.REPORT)
          .decode(ByteBuffer.wrap(bytes))
          .toString
      )
      catch { case _: CharacterCodingException => Left("It is not text: it is not UTF-8.") }
}
