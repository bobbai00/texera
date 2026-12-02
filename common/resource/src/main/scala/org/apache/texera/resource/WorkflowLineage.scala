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

import com.fasterxml.jackson.databind.node.MissingNode
import com.fasterxml.jackson.databind.{JsonNode, ObjectMapper}
import com.typesafe.scalalogging.LazyLogging
import org.apache.texera.dao.SqlServer
import org.apache.texera.dao.jooq.generated.Tables.{
  DATASET_VERSION,
  LINEAGE,
  MODEL_VERSION,
  RESOURCE,
  USER,
  WORKFLOW,
  WORKFLOW_VERSION
}
import org.apache.texera.dao.jooq.generated.enums.{LineageRelationEnum, ResourceKindEnum}
import org.jooq.impl.DSL
import org.jooq.{Condition, DSLContext, Field, Row3, Table}

import scala.jdk.CollectionConverters._
import scala.util.Try
import scala.util.control.NonFatal

/**
  * What a workflow version names, which the `lineage` table holds a row of for each operator that
  * names it: the dataset and model versions its operators read, and the repositories (external
  * resources) whose code its operators were made from. The rows are written with the version
  * ([[record]]), from its content; those of a workflow's newest version saved before versions had
  * them, as the Dashboard service starts ([[backfill]]).
  *
  * What an operator reads is what the workflow canvas draws as its chips, by the same rule
  * (frontend-react, lib/workflow/resources.ts): a setting holds a path because of the property it
  * is, never because its value looks like one.
  *
  *  - [[FileProperty]] holds the path of a file in a version of a dataset or of a model, which a
  *    scan reads: a path that stops at the version names nothing.
  *  - [[VersionProperty]] holds the path of a version of a dataset as a whole, which the file
  *    lister lists: a model's names nothing, and a path that goes on to a file names its version.
  *  - [[ParametersProperty]] holds a UDF's parameters: one whose input type is a dataset or a
  *    model takes a version as a whole, and a path that goes on to a file names nothing.
  *
  * Each version once for an operator, with the file the first of its settings to name it names;
  * a path is read as [[parsePath]] says. What an operator was made from is its
  * [[DerivedFromProperty]], beside its properties: each whole entry, as the canvas reads it
  * (lib/workflow/derivations.ts), so an operator made from two functions has a row for each.
  */
object WorkflowLineage extends LazyLogging {

  /** The property of a scan that holds the path of the file it reads. */
  val FileProperty = "fileName"

  /** The property of the file lister that holds the path of the dataset version it lists. */
  val VersionProperty = "datasetVersionPath"

  /** The property that holds a UDF's parameters, each with its value. */
  val ParametersProperty = "uiParameters"

  /** What an operator was made from, kept beside its properties, which the engine never reads. */
  val DerivedFromProperty = "derivedFrom"

  /** The input types of a UDF's parameter that take a version of a dataset or of a model. */
  private val resourceInputTypes = Set("dataset", "model")

  /**
    * A version of a dataset or of a model, by its path, and the file in it when the path names
    * one.
    *
    * @param owner   the email of the user who owns the resource
    * @param version the name of the version, such as "v1" or "v2 - by island"
    * @param file    the path of the file in the version, such as "islands/biscoe.csv"
    */
  final case class ResourcePath(
      kind: ResourceKindEnum,
      owner: String,
      name: String,
      version: String,
      file: Option[String] = None
  ) {

    /** The version as a whole, without the file. */
    def whole: ResourcePath = copy(file = None)
  }

  /** A source an operator names. */
  sealed trait Source

  /** A version of a dataset or of a model the operator reads, or a file in it. */
  final case class Reads(path: ResourcePath) extends Source

  /**
    * A place in a repository, an external resource, whose code the operator was made from.
    *
    * @param rid      the external resource
    * @param revision the revision the file was read at
    * @param file     the file's path from the repository's root
    * @param symbol   the function or class in the file, where the entry names one
    */
  final case class MadeFrom(rid: Int, revision: String, file: String, symbol: Option[String])
      extends Source

  /** A source an operator of a version names. */
  final case class Naming(operatorId: String, source: Source)

  /** A row of the lineage: a source that an operator of version `vid` names. */
  final case class Row(
      vid: Int,
      operatorId: String,
      relation: LineageRelationEnum,
      rid: Int,
      vno: Option[Int],
      file: Option[String],
      symbol: Option[String]
  )

  private val json = new ObjectMapper()

  /** The first segments that say which kind of resource a path names, written exactly so. */
  private val prefixes: Map[String, ResourceKindEnum] =
    Map("dataset" -> ResourceKindEnum.DATASET, "model" -> ResourceKindEnum.MODEL)

  /** A URI's scheme of two characters or more, as https: and dataset: are; C: is a drive. */
  private val scheme = "^[a-zA-Z][a-zA-Z0-9+.\\-]+:".r

  /**
    * What a path names, read as the server reads it (FileResolver): `/dataset/<owner's
    * email>/<name>/<version>`, or `/model/...`, then the path of a file in the version when it
    * names one. Without the prefix it is a dataset's, as paths were written before models came.
    * Repeated and trailing slashes make no segment. A value that starts with a URI's scheme names
    * a file found already, and so nothing here. None for what names no version.
    */
  def parsePath(value: String): Option[ResourcePath] = {
    val text = trim(value)
    if (scheme.findPrefixOf(text).isDefined) None
    else {
      val segments = text.split("/", -1).toSeq.filter(_.nonEmpty)
      val prefix = segments.headOption.flatMap(prefixes.get)
      prefix.fold(segments)(_ => segments.tail) match {
        case owner +: name +: version +: file =>
          Some(
            ResourcePath(
              prefix.getOrElse(ResourceKindEnum.DATASET),
              owner,
              name,
              version,
              Option.when(file.nonEmpty)(file.mkString("/"))
            )
          )
        case _ => None
      }
    }
  }

  /** What the operators of a workflow's content name, operator by operator, in their order. */
  def named(content: String): Seq[Naming] = named(parsed(content))

  def named(content: JsonNode): Seq[Naming] =
    elements(content.path("operators")).flatMap { operator =>
      text(operator.path("operatorID")).toSeq.flatMap { operatorId =>
        val reads = readsOf(operator.path("operatorProperties")).map(Reads)
        (reads ++ derivationsOf(operator.path(DerivedFromProperty))).map(Naming(operatorId, _))
      }
    }

  /** Writes the rows of version `vid` from its content, as JSON text. */
  def record(ctx: DSLContext, vid: Integer, content: String): Int =
    record(ctx, vid, parsed(content))

  /**
    * Writes the rows of version `vid`, whose content is `content`: for each operator, each source
    * it names, once for each file and function of it the operator names. A dataset or model is
    * found by its owner's email and its name, and its version by the version's name; an external
    * resource by its rid. What a path names that is not there, or is not one alone, has no row, as
    * the engine reads nothing there either. A row the version has already is not written again.
    * Call it in the transaction that inserts the version.
    *
    * @return how many rows it wrote
    */
  def record(ctx: DSLContext, vid: Integer, content: JsonNode): Int = {
    // An operator whose id is longer than the column has no row, rather than its save failing.
    val longest = LINEAGE.OPERATOR_ID.getDataType.length
    val naming = named(content).filter(_.operatorId.length <= longest)
    val versions = resolve(ctx, naming.collect { case Naming(_, Reads(path)) => path.whole })
    val repositories =
      externalResources(ctx, naming.collect { case Naming(_, from: MadeFrom) => from.rid })
    val rows = naming.flatMap {
      case Naming(operatorId, Reads(path)) =>
        versions.get(path.whole).map {
          case (rid, vno) =>
            Row(vid, operatorId, LineageRelationEnum.READS, rid, Some(vno), path.file, None)
        }
      case Naming(operatorId, MadeFrom(rid, _, file, symbol)) =>
        Option.when(repositories.contains(rid))(
          Row(vid, operatorId, LineageRelationEnum.MADE_FROM, rid, None, Some(file), symbol)
        )
    }.distinct
    if (rows.isEmpty) 0
    else
      rows
        .foldLeft(
          ctx.insertInto(
            LINEAGE,
            LINEAGE.VID,
            LINEAGE.OPERATOR_ID,
            LINEAGE.RELATION,
            LINEAGE.RID,
            LINEAGE.VNO,
            LINEAGE.FILE,
            LINEAGE.SYMBOL
          )
        ) { (insert, row) =>
          insert.values(
            vid,
            row.operatorId,
            row.relation,
            Int.box(row.rid),
            row.vno.map(Int.box).orNull,
            row.file.orNull,
            row.symbol.orNull
          )
        }
        .onConflictDoNothing()
        .execute()
  }

  /**
    * Writes the rows of each workflow's newest version that has none, from the workflow's content,
    * which is that version's whole content: so versions saved before they had rows get them. The
    * candidates are found with one query, of the workflows whose content has a property that can
    * name a source at all, so a workflow that names nothing costs nothing; doing it again writes
    * nothing again. A workflow whose rows cannot be written is left, and the others are not.
    *
    * @return how many versions it wrote rows of
    */
  def backfill(ctx: DSLContext): Int = {
    val newest = WORKFLOW_VERSION.as("newest")
    ctx
      .select(WORKFLOW_VERSION.VID, WORKFLOW.CONTENT)
      .from(WORKFLOW)
      .join(WORKFLOW_VERSION)
      .on(WORKFLOW_VERSION.WID.eq(WORKFLOW.WID))
      .where(
        WORKFLOW_VERSION.VNO.eq(
          DSL.select(DSL.max(newest.VNO)).from(newest).where(newest.WID.eq(WORKFLOW.WID))
        )
      )
      .andNotExists(DSL.selectOne().from(LINEAGE).where(LINEAGE.VID.eq(WORKFLOW_VERSION.VID)))
      .and(mayName(WORKFLOW.CONTENT))
      .fetch()
      .asScala
      .count { row =>
        // Each in a transaction of its own, so that one that fails leaves the others be.
        try SqlServer.withTransaction(ctx)(record(_, row.value1(), row.value2())) > 0
        catch {
          case NonFatal(failure) =>
            logger.warn(
              s"The lineage of workflow version ${row.value1()} was not written.",
              failure
            )
            false
        }
      }
  }

  /**
    * Whether a workflow's content has, by its text, a property that can name a source: every
    * content that names one has, and most that name none have not.
    */
  private def mayName(content: Field[String]): Condition =
    DSL.or(
      Seq(FileProperty, VersionProperty, "inputType", DerivedFromProperty)
        .map(key => content.like(s"""%"$key"%"""): Condition): _*
    )

  /** The rows of these workflow versions, by version, then operator, then source, file, function. */
  def rowsOf(ctx: DSLContext, vids: Iterable[Integer]): Seq[Row] = {
    val wanted = vids.filter(_ != null).toSet
    if (wanted.isEmpty) Seq.empty
    else
      ctx
        .select(
          LINEAGE.VID,
          LINEAGE.OPERATOR_ID,
          LINEAGE.RELATION,
          LINEAGE.RID,
          LINEAGE.VNO,
          LINEAGE.FILE,
          LINEAGE.SYMBOL
        )
        .from(LINEAGE)
        .where(LINEAGE.VID.in(wanted.asJava))
        .orderBy(
          LINEAGE.VID.asc(),
          LINEAGE.OPERATOR_ID.asc(),
          LINEAGE.RID.asc(),
          LINEAGE.VNO.asc(),
          LINEAGE.FILE.asc(),
          LINEAGE.SYMBOL.asc()
        )
        .fetch()
        .asScala
        .map(row =>
          Row(
            row.value1().intValue,
            row.value2(),
            row.value3(),
            row.value4().intValue,
            Option(row.value5()).map(_.intValue),
            Option(row.value6()),
            Option(row.value7())
          )
        )
        .toSeq
  }

  /** A kind's version table, with the columns a path is resolved by. */
  private case class VersionTable(
      table: Table[_],
      resource: Field[Integer],
      vno: Field[Integer],
      name: Field[String]
  )

  private val versionTables: Map[ResourceKindEnum, VersionTable] = Map(
    ResourceKindEnum.DATASET -> VersionTable(
      DATASET_VERSION,
      DATASET_VERSION.DID,
      DATASET_VERSION.VNO,
      DATASET_VERSION.NAME
    ),
    ResourceKindEnum.MODEL -> VersionTable(
      MODEL_VERSION,
      MODEL_VERSION.MID,
      MODEL_VERSION.VNO,
      MODEL_VERSION.NAME
    )
  )

  /**
    * The rid and the vno of each of `paths`, versions as a whole, that names one version there is:
    * the resource of its kind that the user with the owner's email owns under its name, and the
    * version of it with the version's name. A query for each kind.
    */
  private def resolve(ctx: DSLContext, paths: Seq[ResourcePath]): Map[ResourcePath, (Int, Int)] =
    paths.distinct.groupBy(_.kind).flatMap {
      case (kind, ofKind) =>
        val versions = versionTables(kind)
        val asked: Seq[Row3[String, String, String]] =
          ofKind.map(path => DSL.row(path.owner, path.name, path.version))
        ctx
          .select(USER.EMAIL, RESOURCE.NAME, versions.name, RESOURCE.RID, versions.vno)
          .from(RESOURCE)
          .join(USER)
          .on(USER.UID.eq(RESOURCE.OWNER_UID))
          .join(versions.table)
          .on(versions.resource.eq(RESOURCE.RID))
          .where(RESOURCE.KIND.eq(kind))
          .and(DSL.row(USER.EMAIL, RESOURCE.NAME, versions.name).in(asked.asJava))
          .fetch()
          .asScala
          .toSeq
          .groupMap(row => ResourcePath(kind, row.value1(), row.value2(), row.value3()))(row =>
            (row.value4().intValue, row.value5().intValue)
          )
          .collect { case (path, Seq(found)) => path -> found }
    }

  /** Which of `rids` are external resources. */
  private def externalResources(ctx: DSLContext, rids: Seq[Int]): Set[Int] =
    if (rids.isEmpty) Set.empty
    else
      ctx
        .select(RESOURCE.RID)
        .from(RESOURCE)
        .where(RESOURCE.RID.in(rids.distinct.map(Int.box).asJava))
        .and(RESOURCE.KIND.eq(ResourceKindEnum.EXTERNAL_RESOURCE))
        .fetch(RESOURCE.RID)
        .asScala
        .map(_.intValue)
        .toSet

  /**
    * The versions an operator's settings name, each once, in the order of its settings, with the
    * file the first setting to name it names.
    */
  private def readsOf(properties: JsonNode): Seq[ResourcePath] =
    fields(properties)
      .flatMap { case (key, value) => pathsIn(key, value) }
      .distinctBy(_.whole)

  /** What the value of a setting names, as the server reads its property: nothing for most. */
  private def pathsIn(key: String, value: JsonNode): Seq[ResourcePath] =
    key match {
      // A parameter takes a version as a whole: a path that goes on to a file names none.
      case ParametersProperty =>
        resourceParameters(value).flatMap(parsePath).filter(_.file.isEmpty)
      // A scan reads a file of a version: a path that stops at the version names none.
      case FileProperty => stringIn(value).flatMap(parsePath).filter(_.file.isDefined).toSeq
      // The lister lists a version of a dataset, as far as the version that the path names.
      case VersionProperty =>
        stringIn(value)
          .flatMap(parsePath)
          .filter(_.kind == ResourceKindEnum.DATASET)
          .map(_.whole)
          .toSeq
      case _ => Seq.empty
    }

  /**
    * The values of the parameters that take a version of a resource, as the backend keeps
    * parameters (UiUdfParameterContract): each with a name and a value of text, and an input type
    * that names a kind of resource exactly.
    */
  private def resourceParameters(parameters: JsonNode): Seq[String] =
    elements(parameters).flatMap { parameter =>
      val named = stringIn(parameter.path("attribute").path("attributeName")).exists(_.nonEmpty)
      val takesVersion = stringIn(parameter.path("inputType")).exists(resourceInputTypes.contains)
      if (named && takesVersion) stringIn(parameter.path("value")) else None
    }

  /**
    * What an operator was made from, each once, in the order it says them: of the entries, those
    * that are whole, with the rid of a resource, a name, a revision and a path, and maybe the
    * function.
    */
  private def derivationsOf(derivedFrom: JsonNode): Seq[MadeFrom] =
    elements(derivedFrom).flatMap { entry =>
      for {
        rid <- integerIn(entry.path("rid"))
        _ <- text(entry.path("name"))
        revision <- text(entry.path("revision"))
        file <- text(entry.path("path"))
      } yield MadeFrom(rid, revision, file, text(entry.path("symbol")))
    }.distinct

  private def parsed(content: String): JsonNode =
    Try(json.readTree(content)).toOption.flatMap(Option(_)).getOrElse(MissingNode.getInstance)

  /** The elements of an array; nothing for another value. */
  private def elements(node: JsonNode): Seq[JsonNode] =
    if (node.isArray) node.elements().asScala.toSeq else Seq.empty

  /** The fields of an object, in its order; nothing for another value. */
  private def fields(node: JsonNode): Seq[(String, JsonNode)] =
    if (node.isObject) node.fields().asScala.map(entry => entry.getKey -> entry.getValue).toSeq
    else Seq.empty

  private def stringIn(node: JsonNode): Option[String] =
    Option.when(node.isTextual)(node.textValue)

  /** A string with something besides white space in it, as it is. */
  private def text(node: JsonNode): Option[String] =
    stringIn(node).filter(_.exists(!spaces.contains(_)))

  /** A whole number, written as one or not (21 and 21.0 alike), that a rid can be. */
  private def integerIn(node: JsonNode): Option[Int] =
    Option
      .when(node.isNumber)(node.decimalValue)
      .filter(number => number.signum == 0 || number.stripTrailingZeros.scale <= 0)
      .flatMap(number => Try(number.intValueExact).toOption)

  /** The white space JavaScript's trim removes, which is what the canvas trims a path of. */
  private val spaces: Set[Char] =
    (Seq(0x09, 0x0a, 0x0b, 0x0c, 0x0d, 0x20, 0xa0, 0x1680, 0x2028, 0x2029, 0x202f, 0x205f, 0x3000,
      0xfeff) ++ (0x2000 to 0x200a)).map(_.toChar).toSet

  private def trim(text: String): String =
    text.dropWhile(spaces.contains).reverse.dropWhile(spaces.contains).reverse
}
