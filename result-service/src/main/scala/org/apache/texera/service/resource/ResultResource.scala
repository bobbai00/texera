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

package org.apache.texera.service.resource

import com.fasterxml.jackson.databind.node.ObjectNode
import com.typesafe.scalalogging.LazyLogging
import io.dropwizard.auth.Auth
import jakarta.annotation.security.RolesAllowed
import jakarta.ws.rs.core.MediaType
import jakarta.ws.rs.{
  BadRequestException,
  DefaultValue,
  ForbiddenException,
  GET,
  NotFoundException,
  Path,
  PathParam,
  Produces,
  QueryParam,
  ServiceUnavailableException
}
import org.apache.iceberg.exceptions.{
  ForbiddenException => CatalogForbiddenException,
  NotAuthorizedException => CatalogNotAuthorizedException
}
import org.apache.texera.amber.core.storage.model.VirtualDocument
import org.apache.texera.amber.core.storage.{
  DocumentFactory,
  DocumentNotFoundException,
  WarehouseReadGuard,
  WarehouseUnavailableException
}
import org.apache.texera.amber.core.tuple.{Attribute, Schema, Tuple, TupleUtils}
import org.apache.texera.amber.core.workflow.GlobalPortIdentity
import org.apache.texera.amber.util.serde.GlobalPortIdentitySerde
import org.apache.texera.auth.SessionUser
import org.apache.texera.dao.SqlServer
import org.apache.texera.dao.jooq.generated.Tables.{
  OPERATOR_PORT_EXECUTIONS,
  USER,
  WORKFLOW_EXECUTIONS,
  WORKFLOW_VERSION
}
import org.apache.texera.dao.jooq.generated.enums.{OutputModeEnum, ResourceKindEnum}
import org.apache.texera.resource.{AccessLevel, ComputingUnits, ResourceAccess, Resources, Results}
import org.apache.texera.service.resource.ResultResource._
import org.jooq.DSLContext

import java.net.URI
import java.util.Locale
import scala.jdk.CollectionConverters._

object ResultResource {
  // A page is read into memory in a service everyone shares, so one request must not be able to
  // ask for a whole table. This is far above the rows a result panel shows at once.
  private val MaxPageSize = 1000

  private def context: DSLContext = SqlServer.getInstance().createDSLContext()

  case class LatestExecution(eid: Integer)

  /** One result of an execution. `outputMode` and `rowCount` are empty where not recorded. */
  case class PortResult(
      operatorId: String,
      portIndex: Int,
      outputMode: Option[String],
      rowCount: Option[Long]
  )

  case class ResultPage(table: List[ObjectNode], schema: List[Attribute], rowCount: Long)

  /**
    * A result a workflow keeps (design/workflow-graph.md, "Step 3"), as its catalog resource
    * `rid`: the node of the workflow it is the result of, and its versions, newest first.
    */
  case class WorkflowResult(rid: Integer, node: String, name: String, versions: List[ResultVersion])

  /**
    * A version of a result a workflow keeps: what one run computed.
    *
    * @param outputMode   how the run wrote it, where its row said: "SINGLE_SNAPSHOT" is a
    *                     visualization
    * @param creatorName  who asked for the run
    * @param creationTime when the version was made, in epoch milliseconds
    * @param executionId  the run; empty once it is deleted
    */
  case class ResultVersion(
      vno: Int,
      rowCount: Long,
      outputMode: Option[String],
      creatorName: String,
      creationTime: Long,
      executionId: Option[Integer]
  )

  /** A result an execution stored, as its row in `operator_port_executions` records it. */
  private case class StoredResult(
      port: GlobalPortIdentity,
      uri: URI,
      outputMode: Option[OutputModeEnum],
      rowCount: Option[Long]
  )
}

/**
  * Reads the results of an execution, running or finished. Each read loads the table's current
  * snapshot, so the pages of a running execution are as fresh as what it has committed.
  */
@Path("/results")
@Produces(Array(MediaType.APPLICATION_JSON))
@RolesAllowed(Array("REGULAR", "ADMIN"))
class ResultResource extends LazyLogging {

  /**
    * The caller's own latest finished execution of a workflow: the newest the Dashboard service
    * has closed, however it ended. One that an agent asked for and nobody approved never started,
    * so it does not count. It names only an execution the caller started, so it needs no access
    * check of its own.
    */
  @GET
  @Path("/workflows/{wid}/latest-execution")
  def getLatestExecution(
      @PathParam("wid") wid: Integer,
      @Auth user: SessionUser
  ): LatestExecution = {
    val eid = context
      .select(WORKFLOW_EXECUTIONS.EID)
      .from(WORKFLOW_EXECUTIONS)
      .join(WORKFLOW_VERSION)
      .on(WORKFLOW_VERSION.VID.eq(WORKFLOW_EXECUTIONS.VID))
      .where(WORKFLOW_VERSION.WID.eq(wid))
      .and(WORKFLOW_EXECUTIONS.UID.eq(user.getUid))
      .and(WORKFLOW_EXECUTIONS.ENDED_AT.isNotNull)
      .and(WORKFLOW_EXECUTIONS.AWAITS_APPROVAL.isFalse)
      .orderBy(WORKFLOW_EXECUTIONS.EID.desc())
      .limit(1)
      .fetchOneInto(classOf[Integer])
    if (eid == null) {
      throw new NotFoundException(s"you have no finished execution of workflow $wid")
    }
    LatestExecution(eid)
  }

  /** The results of an execution, read from the database alone. */
  @GET
  @Path("/executions/{eid}")
  def getResults(@PathParam("eid") eid: Integer, @Auth user: SessionUser): List[PortResult] = {
    requireReadable(eid, user)
    storedResults(eid)
      .map(result =>
        PortResult(
          result.port.opId.logicalOpId.id,
          result.port.portId.id,
          result.outputMode.map(_.getLiteral),
          result.rowCount
        )
      )
      .sortBy(result => (result.operatorId, result.portIndex))
  }

  /** One page of an operator's result. `pageIndex` starts from 1. */
  @GET
  @Path("/executions/{eid}/operators/{operatorId}/pages")
  def getPage(
      @PathParam("eid") eid: Integer,
      @PathParam("operatorId") operatorId: String,
      @QueryParam("port") @DefaultValue("0") port: Int,
      @QueryParam("pageIndex") @DefaultValue("1") pageIndex: Int,
      @QueryParam("pageSize") @DefaultValue("10") pageSize: Int,
      @QueryParam("columnOffset") @DefaultValue("0") columnOffset: Int,
      @QueryParam("columnLimit") @DefaultValue("2147483647") columnLimit: Int,
      @QueryParam("columnSearch") @DefaultValue("") columnSearch: String,
      @Auth user: SessionUser
  ): ResultPage = {
    requireReadable(eid, user)
    val result = storedResult(eid, operatorId, port)
    pageOf(
      result.uri,
      s"the result of operator $operatorId",
      // A result with no recorded output mode is not treated as a visualization.
      result.outputMode.contains(OutputModeEnum.SINGLE_SNAPSHOT),
      pageIndex,
      pageSize,
      columnOffset,
      columnLimit,
      columnSearch
    )
  }

  /**
    * The results workflow `wid` keeps that the caller may read: whoever may read the workflow and
    * everything each was made from ([[ResourceAccess]]). Each comes with its versions, newest
    * first; one with no version yet is left out.
    */
  @GET
  @Path("/workflows/{wid}/kept")
  def getKeptResults(
      @PathParam("wid") wid: Integer,
      @Auth user: SessionUser
  ): List[WorkflowResult] = {
    val db = context
    val readable = Results
      .of(db, wid)
      .toList
      .filter {
        case (_, rid) =>
          ResourceAccess.levelOf(db, rid, user.getUid, ResourceKindEnum.RESULT) >= AccessLevel.Read
      }
    val versions = readable.map { case (_, rid) => rid -> Results.versions(db, rid) }.toMap
    val names = creatorNames(db, versions.values.flatten.map(_.creator).toSet)
    readable
      .flatMap {
        case (node, rid) =>
          Resources.find(db, rid).filter(_ => versions(rid).nonEmpty).map { resource =>
            WorkflowResult(
              rid,
              node,
              resource.getName,
              versions(rid).toList.map(version =>
                ResultVersion(
                  version.vno,
                  version.rowCount,
                  version.outputMode.map(_.getLiteral),
                  names.getOrElse(version.creator, ""),
                  version.creationTime.getTime,
                  version.eid
                )
              )
            )
          }
      }
      .sortBy(_.node)
  }

  /**
    * One page of version `vno` of result `rid`, a result a workflow keeps, for whoever may read
    * it ([[ResourceAccess]]). `pageIndex` starts from 1. A result the caller may not read is
    * answered as one that is not there, so ids cannot be probed.
    */
  @GET
  @Path("/kept/{rid}/versions/{vno}/pages")
  def getVersionPage(
      @PathParam("rid") rid: Integer,
      @PathParam("vno") vno: Int,
      @QueryParam("pageIndex") @DefaultValue("1") pageIndex: Int,
      @QueryParam("pageSize") @DefaultValue("10") pageSize: Int,
      @QueryParam("columnOffset") @DefaultValue("0") columnOffset: Int,
      @QueryParam("columnLimit") @DefaultValue("2147483647") columnLimit: Int,
      @QueryParam("columnSearch") @DefaultValue("") columnSearch: String,
      @Auth user: SessionUser
  ): ResultPage = {
    val db = context
    if (ResourceAccess.levelOf(db, rid, user.getUid, ResourceKindEnum.RESULT) < AccessLevel.Read)
      throw new NotFoundException(s"No result $rid.")
    val version = Results
      .version(db, rid, vno)
      .getOrElse(throw new NotFoundException(s"The result $rid has no version $vno."))
    pageOf(
      version.uri,
      s"version $vno of result $rid",
      version.outputMode.contains(OutputModeEnum.SINGLE_SNAPSHOT),
      pageIndex,
      pageSize,
      columnOffset,
      columnLimit,
      columnSearch
    )
  }

  /**
    * A page of the table at `uri`, `described` in what is answered when it cannot be read: the
    * rows of page `pageIndex`, from 1, of `pageSize` rows each, in the columns whose names hold
    * `columnSearch`, from the `columnOffset`th, `columnLimit` of them at most.
    */
  private def pageOf(
      uri: URI,
      described: String,
      visualization: Boolean,
      pageIndex: Int,
      pageSize: Int,
      columnOffset: Int,
      columnLimit: Int,
      columnSearch: String
  ): ResultPage = {
    if (
      pageIndex < 1 || pageSize < 1 || pageSize > MaxPageSize || columnOffset < 0 ||
      columnLimit < 0 || pageIndex.toLong * pageSize > Int.MaxValue
    ) {
      throw new BadRequestException("the page or column range is out of bounds")
    }
    val (document, schema) = openResult(uri, described)
    val columns = schema.getAttributeNames
      .filter(_.toLowerCase(Locale.ROOT).contains(columnSearch.toLowerCase(Locale.ROOT)))
      .drop(columnOffset)
      .take(columnLimit)
    val from = pageSize * (pageIndex - 1)
    // A visualization is HTML in a single cell, so it is sent whole, as the computing unit's result
    // push sends it.
    // Convert one row at a time, so building a page keeps at most one decoded row in memory. The
    // JSON keeps only a preview of each long value, except in a visualization.
    val table = document
      .getRange(from, from + pageSize, Some(columns))
      .map(row => TupleUtils.convertTuplesToJson(List(row), visualization).head)
      .toList
    ResultPage(
      table,
      columns.map(schema.getAttribute),
      document.getCount
    )
  }

  /** Per-column statistics of an operator's result, from the table's manifests. */
  @GET
  @Path("/executions/{eid}/operators/{operatorId}/statistics")
  def getStatistics(
      @PathParam("eid") eid: Integer,
      @PathParam("operatorId") operatorId: String,
      @QueryParam("port") @DefaultValue("0") port: Int,
      @Auth user: SessionUser
  ): Map[String, Map[String, Any]] = {
    requireReadable(eid, user)
    openResult(
      storedResult(eid, operatorId, port).uri,
      s"the result of operator $operatorId"
    )._1.getTableStatistics
  }

  /** The names of the users `uids`, by their ids. */
  private def creatorNames(db: DSLContext, uids: Set[Integer]): Map[Integer, String] =
    if (uids.isEmpty) Map.empty
    else
      db.select(USER.UID, USER.NAME)
        .from(USER)
        .where(USER.UID.in(uids.asJava))
        .fetch()
        .asScala
        .map(row => row.value1() -> row.value2())
        .toMap

  /**
    * The caller may read an execution they started, or one that ran on a computing unit they can
    * use: the boundary these rows sit behind today, when they are read through that unit. Access
    * to the workflow is not enough, whether it is public or granted, since a run reads datasets
    * with the access of the user who started it, and anyone who can write a workflow can grant
    * reading it. An execution that does not exist gets the same refusal, so ids cannot be probed.
    */
  private def requireReadable(eid: Integer, user: SessionUser): Unit = {
    val execution = context
      .select(WORKFLOW_EXECUTIONS.UID, WORKFLOW_EXECUTIONS.CUID)
      .from(WORKFLOW_EXECUTIONS)
      .where(WORKFLOW_EXECUTIONS.EID.eq(eid))
      .fetchOne()
    val readable = execution != null && (
      execution.value1() == user.getUid ||
        Option(execution.value2()).exists(cuid =>
          ComputingUnits.levelOf(cuid, user.getUid) >= AccessLevel.Read
        )
    )
    if (!readable) {
      throw new ForbiddenException(s"you cannot read the results of execution $eid")
    }
  }

  /**
    * The results an execution stored, one for each external output port that has a table. All
    * three endpoints read them here, so they agree on which row belongs to which port.
    */
  private def storedResults(eid: Integer): List[StoredResult] =
    context
      .select(
        OPERATOR_PORT_EXECUTIONS.GLOBAL_PORT_ID,
        OPERATOR_PORT_EXECUTIONS.RESULT_URI,
        OPERATOR_PORT_EXECUTIONS.OUTPUT_MODE,
        OPERATOR_PORT_EXECUTIONS.RESULT_COUNT
      )
      .from(OPERATOR_PORT_EXECUTIONS)
      .where(OPERATOR_PORT_EXECUTIONS.WORKFLOW_EXECUTION_ID.eq(eid))
      .and(OPERATOR_PORT_EXECUTIONS.RESULT_URI.ne(""))
      .fetch()
      .asScala
      .toList
      .map(row =>
        StoredResult(
          GlobalPortIdentitySerde.deserializeFromString(row.value1()),
          URI.create(row.value2()),
          Option(row.value3()),
          Option(row.value4()).map(_.longValue)
        )
      )
      .filterNot(_.port.portId.internal)

  private def storedResult(eid: Integer, operatorId: String, port: Int): StoredResult =
    storedResults(eid)
      .find(result =>
        result.port.opId.logicalOpId.id == operatorId && result.port.portId.id == port
      )
      .getOrElse(throw new NotFoundException(s"no result for operator $operatorId, port $port"))

  /**
    * Opens a stored result, `described` in what is answered when it cannot be. A catalog that
    * refuses this service, by not accepting its token or by not letting it read the table, is
    * answered as the service being unavailable: the deployment is set up wrong, and no caller can
    * work around it.
    */
  private def openResult(uri: URI, described: String): (VirtualDocument[Tuple], Schema) =
    try {
      WarehouseReadGuard.assertReadable(uri)
      val document = DocumentFactory.openDocument(uri)
      (document._1.asInstanceOf[VirtualDocument[Tuple]], document._2.get)
    } catch {
      case e: WarehouseUnavailableException => throw new ServiceUnavailableException(e.getMessage)
      case e @ (_: CatalogNotAuthorizedException | _: CatalogForbiddenException) =>
        logger.warn(s"the catalog refused to open the result at $uri", e)
        throw new ServiceUnavailableException(
          s"$described cannot be read: the catalog refused this service"
        )
      case _: DocumentNotFoundException =>
        throw new NotFoundException(s"$described is no longer stored")
    }
}
