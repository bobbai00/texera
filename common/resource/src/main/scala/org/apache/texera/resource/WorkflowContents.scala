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

import com.fasterxml.jackson.databind.node.{MissingNode, ObjectNode}
import com.fasterxml.jackson.databind.{JsonNode, ObjectMapper}

import java.util.UUID
import scala.jdk.CollectionConverters.{IteratorHasAsScala, SeqHasAsJava}
import scala.util.Try

/**
  * A workflow's saved content (`WorkflowContent` in api/workflow.tsp, design/workflow-graph.md)
  * as the services that keep, copy and trace saved workflows read it. It is read from Jackson's
  * tree by the contract's field names: these modules do not have the contract's generated types,
  * which only the compiler and the services that depend on it have (build.sbt).
  *
  * A saved content is not checked as the compiler checks a workflow: what is not as the contract
  * has it, a node without an id or a list that is no list, is left out of what is read here.
  */
object WorkflowContents {

  private val Versions = "versions"
  private val ExternalResources = "externalResources"
  private val Results = "results"
  private val ResultVersions = "resultVersions"
  private val Operations = "operations"
  private val Reads = "reads"
  private val Notes = "notes"

  /** The lists of nodes, each of which has a place on the canvas. */
  private val NodeLists =
    Seq(Versions, ExternalResources, Results, ResultVersions, Operations, Notes)

  /** A version of a dataset or of a model, by its ids. */
  final case class VersionNode(id: String, rid: Int, vno: Int)

  /** A version of a result a workflow keeps, by its ids, which a data port reads (Results). */
  final case class ResultVersionNode(id: String, rid: Int, vno: Int)

  /**
    * An external resource, a repository whose code operations were made from, at the commit its
    * code is read at.
    */
  final case class ExternalResourceNode(id: String, rid: Int, revision: Option[String])

  /**
    * What an output port of an operation makes: the operation is its "makes" edge.
    *
    * @param port its output port's place, from 0
    * @param kept whether executions keep it, as a result of the workflow (Results)
    */
  final case class ResultNode(id: String, operation: String, port: Int, kept: Boolean)

  /**
    * An operation, with the name it goes by on the workflow, if it was given one, and whether
    * executions leave it out.
    */
  final case class OperationNode(
      id: String,
      operatorType: Option[String],
      name: Option[String],
      disabled: Boolean
  )

  /**
    * A "reads" edge: what is read, a node by its id, and the operation and the port it is read
    * into, with the file it names and, for code, the function or the class in it.
    *
    * @param port a data port by its id (`input-0`), `setting:<key>`, `parameter:<name>` or `code`
    */
  final case class Read(
      id: String,
      resource: String,
      operation: String,
      port: String,
      file: Option[String],
      symbol: Option[String]
  )

  /** A workflow's nodes and reads, each list in its order. */
  final case class Graph(
      versions: Seq[VersionNode],
      externalResources: Seq[ExternalResourceNode],
      results: Seq[ResultNode],
      resultVersions: Seq[ResultVersionNode],
      operations: Seq[OperationNode],
      reads: Seq[Read]
  ) {

    /** The operation that makes each result, by the result's id. */
    def makers: Map[String, String] = results.map(result => result.id -> result.operation).toMap
  }

  private val json = new ObjectMapper()

  // An output port's id, as the contract writes it: its side and its place on that side.
  private val OutputPort = "output-(0|[1-9][0-9]{0,8})".r

  /** The graph of a workflow's content, as JSON text: an empty one for text that is no JSON. */
  def graphOf(content: String): Graph =
    graphOf(
      Try(json.readTree(content)).toOption.flatMap(Option(_)).getOrElse(MissingNode.getInstance)
    )

  /** The graph of a workflow's content. */
  def graphOf(content: JsonNode): Graph =
    Graph(
      versions = objectsIn(content, Versions).flatMap { node =>
        for {
          id <- text(node.get("id"))
          rid <- integerIn(node.get("rid"))
          vno <- integerIn(node.get("vno"))
        } yield VersionNode(id, rid, vno)
      },
      externalResources = objectsIn(content, ExternalResources).flatMap { node =>
        for {
          id <- text(node.get("id"))
          rid <- integerIn(node.get("rid"))
        } yield ExternalResourceNode(id, rid, text(node.get("revision")))
      },
      results = objectsIn(content, Results).flatMap { node =>
        for {
          id <- text(node.get("id"))
          operation <- text(node.get("operation"))
          port <- text(node.get("port")).collect { case OutputPort(place) => place.toInt }
        } yield ResultNode(id, operation, port, node.path("kept").asBoolean(false))
      },
      resultVersions = objectsIn(content, ResultVersions).flatMap { node =>
        for {
          id <- text(node.get("id"))
          rid <- integerIn(node.get("rid"))
          vno <- integerIn(node.get("vno"))
        } yield ResultVersionNode(id, rid, vno)
      },
      operations = objectsIn(content, Operations).flatMap { node =>
        text(node.get("id")).map(id =>
          OperationNode(
            id,
            text(node.get("operatorType")),
            text(node.get("name")),
            node.path("disabled").asBoolean(false)
          )
        )
      },
      reads = objectsIn(content, Reads).flatMap { node =>
        for {
          id <- text(node.get("id"))
          resource <- text(node.get("resource"))
          operation <- text(node.get("operation"))
          port <- text(node.get("port"))
        } yield Read(
          id,
          resource,
          operation,
          port,
          text(node.get("file")),
          text(node.get("symbol"))
        )
      }
    )

  /**
    * A copy of a workflow's content with a new id for each node and each read, made as the app
    * makes ids (frontend-react/src/lib/workflow/model.ts, newNodeId and resultIdOf, and
    * operator-schema.ts, newOperationId): an operation's is `<operator type>-operator-<UUID>`, a
    * result's is its operation's new id and its port, `<operation>:<port>`, and every other's is
    * `<kind>-<UUID>`. What names a node moves with it: a result's operation, and a read's
    * resource and operation. A reference to no node of the content is left as it is.
    *
    * @throws IllegalArgumentException if the content is no JSON object
    */
  def withNewIds(content: String): String = {
    val workflow = Try(json.readTree(content)).toOption match {
      case Some(node: ObjectNode) => node
      case _                      => throw new IllegalArgumentException("The content is no workflow's.")
    }
    val operations = newIdsIn(workflow, Operations)(operation =>
      s"${text(operation.get("operatorType")).getOrElse("operation")}-operator-${UUID.randomUUID()}"
    )
    val results = newIdsIn(workflow, Results)(result =>
      s"${movedTo(operations, result.get("operation"))}:${result.path("port").asText()}"
    )
    val resources = results ++
      newIdsIn(workflow, Versions)(_ => newId("version")) ++
      newIdsIn(workflow, ExternalResources)(_ => newId("external-resource")) ++
      newIdsIn(workflow, ResultVersions)(_ => newId("result-version"))
    val ids = Map(
      Operations -> operations,
      Results -> results,
      Versions -> resources,
      ExternalResources -> resources,
      ResultVersions -> resources,
      Reads -> newIdsIn(workflow, Reads)(_ => newId("read")),
      Notes -> newIdsIn(workflow, Notes)(_ => newId("note"))
    )
    ids.foreach {
      case (list, newIds) => objectsIn(workflow, list).foreach(move(_, "id", newIds))
    }
    objectsIn(workflow, Results).foreach(move(_, "operation", operations))
    objectsIn(workflow, Reads).foreach { read =>
      move(read, "resource", resources)
      move(read, "operation", operations)
    }
    json.writeValueAsString(workflow)
  }

  /**
    * Whether two workflows' contents are the same but for the places of their nodes: each node's
    * `position` is left out of both before they are compared, and the nodes and the reads are
    * compared by their ids, whatever order a list has them in. The room keeps them in an order of
    * its own, so a workflow made elsewhere, as an example is, saves them in another.
    */
  def sameButPlaces(one: JsonNode, other: JsonNode): Boolean =
    comparable(one) == comparable(other)

  private def comparable(content: JsonNode): JsonNode = {
    val copy = content.deepCopy[JsonNode]()
    copy match {
      case workflow: ObjectNode =>
        NodeLists.foreach(list => objectsIn(workflow, list).foreach(_.remove("position")))
        (NodeLists :+ Reads).filter(list => Option(workflow.get(list)).exists(_.isArray)).foreach {
          list =>
            val inOrder = workflow
              .get(list)
              .elements()
              .asScala
              .toSeq
              .sortBy(node => text(node.get("id")).getOrElse(""))
            workflow.putArray(list).addAll(inOrder.asJava)
        }
      case _ =>
    }
    copy
  }

  private def newId(kind: String): String = s"$kind-${UUID.randomUUID()}"

  // The new id of each node of `list` that has an id, by its old one.
  private def newIdsIn(workflow: JsonNode, list: String)(
      make: ObjectNode => String
  ): Map[String, String] =
    objectsIn(workflow, list).flatMap(node => text(node.get("id")).map(_ -> make(node))).toMap

  // The new id of the node `reference` names: the same, if `newIds` has none of it.
  private def movedTo(newIds: Map[String, String], reference: JsonNode): String =
    text(reference).map(id => newIds.getOrElse(id, id)).getOrElse("")

  // Names in `field` of `node` the new id of the node it names, if `newIds` has one of it.
  private def move(node: ObjectNode, field: String, newIds: Map[String, String]): Unit =
    text(node.get(field)).flatMap(newIds.get).foreach(node.put(field, _))

  /** The objects in the list `list` of `content`: none when it has no such list. */
  private def objectsIn(content: JsonNode, list: String): Seq[ObjectNode] =
    Option(content.get(list)).filter(_.isArray).toSeq.flatMap { array =>
      array.elements().asScala.collect { case node: ObjectNode => node }.toSeq
    }

  /** A string with something besides white space in it, as it is. */
  private def text(node: JsonNode): Option[String] =
    Option(node).filter(_.isTextual).map(_.textValue).filter(_.trim.nonEmpty)

  /** A whole number, written as one or not (21 and 21.0 alike), that an id can be. */
  private def integerIn(node: JsonNode): Option[Int] =
    Option(node)
      .filter(_.isNumber)
      .map(_.decimalValue)
      .filter(number => number.signum == 0 || number.stripTrailingZeros.scale <= 0)
      .flatMap(number => Try(number.intValueExact).toOption)
}
