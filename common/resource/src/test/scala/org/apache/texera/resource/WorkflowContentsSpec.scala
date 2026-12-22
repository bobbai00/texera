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

import com.fasterxml.jackson.databind.node.ObjectNode
import com.fasterxml.jackson.databind.{JsonNode, ObjectMapper}
import org.apache.texera.resource.WorkflowContents._
import org.scalatest.flatspec.AnyFlatSpec
import org.scalatest.matchers.should.Matchers

import scala.jdk.CollectionConverters.{IteratorHasAsScala, SeqHasAsJava}

/** A workflow's saved content, as the services that keep, copy and trace workflows read it. */
class WorkflowContentsSpec extends AnyFlatSpec with Matchers {

  private val json = new ObjectMapper()

  /**
    * A workflow that reads a file of a version into a scan, whose result a UDF made from a
    * repository's code reads beside a version of a result another workflow keeps, with a note
    * beside them.
    */
  private val workflow =
    """{
      |"versions":[{"id":"version-1","rid":7,"vno":2,"position":{"x":0,"y":0}}],
      |"externalResources":[{"id":"external-resource-1","rid":21,"name":"brainglobe-utils",
      |  "revision":"9f3b2c1","position":{"x":0,"y":200}}],
      |"results":[
      |  {"id":"op-scan:output-0","operation":"op-scan","port":"output-0","kept":true,
      |   "position":{"x":200,"y":0}},
      |  {"id":"op-udf:output-0","operation":"op-udf","port":"output-0","kept":false,
      |   "position":{"x":600,"y":0}}],
      |"resultVersions":[{"id":"result-version-1","rid":40,"vno":3,"position":{"x":200,"y":200}}],
      |"operations":[
      |  {"id":"op-scan","operatorType":"CSVFileScan","operatorVersion":"1",
      |   "settings":{"fileEncoding":"UTF_8"},"inputPorts":[],"outputPorts":[{"portID":"output-0"}],
      |   "position":{"x":100,"y":0}},
      |  {"id":"op-udf","operatorType":"PythonUDFV2","operatorVersion":"1","name":"Count",
      |   "settings":{"code":"pass"},"inputPorts":[{"portID":"input-0"}],
      |   "outputPorts":[{"portID":"output-0"}],"disabled":true,"position":{"x":400,"y":0}}],
      |"reads":[
      |  {"id":"read-1","resource":"version-1","operation":"op-scan","port":"setting:fileName",
      |   "file":"islands/biscoe.csv"},
      |  {"id":"read-2","resource":"op-scan:output-0","operation":"op-udf","port":"input-0"},
      |  {"id":"read-3","resource":"external-resource-1","operation":"op-udf","port":"code",
      |   "file":"analysis.py","symbol":"count_points"},
      |  {"id":"read-4","resource":"result-version-1","operation":"op-udf","port":"input-0"}],
      |"notes":[{"id":"note-1","comments":[],"position":{"x":0,"y":400}}],
      |"settings":{"dataTransferBatchSize":400}
      |}""".stripMargin

  "The graph of a workflow" should "be its nodes and its reads, each list in its order" in {
    graphOf(workflow) shouldBe Graph(
      versions = Seq(VersionNode("version-1", 7, 2)),
      externalResources = Seq(ExternalResourceNode("external-resource-1", 21, Some("9f3b2c1"))),
      results = Seq(
        ResultNode("op-scan:output-0", "op-scan", 0, kept = true),
        ResultNode("op-udf:output-0", "op-udf", 0, kept = false)
      ),
      resultVersions = Seq(ResultVersionNode("result-version-1", 40, 3)),
      operations = Seq(
        OperationNode("op-scan", Some("CSVFileScan"), None, disabled = false),
        OperationNode("op-udf", Some("PythonUDFV2"), Some("Count"), disabled = true)
      ),
      reads = Seq(
        Read(
          "read-1",
          "version-1",
          "op-scan",
          "setting:fileName",
          Some("islands/biscoe.csv"),
          None
        ),
        Read("read-2", "op-scan:output-0", "op-udf", "input-0", None, None),
        Read(
          "read-3",
          "external-resource-1",
          "op-udf",
          "code",
          Some("analysis.py"),
          Some("count_points")
        ),
        Read("read-4", "result-version-1", "op-udf", "input-0", None, None)
      )
    )
    graphOf(workflow).makers shouldBe
      Map("op-scan:output-0" -> "op-scan", "op-udf:output-0" -> "op-udf")
  }

  it should "leave out what is not as the contract has it" in {
    graphOf(
      """{"versions":[{"id":"a","rid":7.0,"vno":1},{"id":"b","rid":"7","vno":1},
        |{"id":"c","rid":2.5,"vno":1},{"rid":7,"vno":1},{"id":" ","rid":7,"vno":1},null,"x"],
        |"operations":{"id":"op"},
        |"reads":[{"id":"r","resource":"a","operation":"op","port":"input-0"},
        |{"id":"s","resource":"a","operation":"op"},{"id":"t","resource":"a"}]}""".stripMargin
    ) shouldBe Graph(
      versions = Seq(VersionNode("a", 7, 1)),
      externalResources = Nil,
      results = Nil,
      resultVersions = Nil,
      operations = Nil,
      reads = Seq(Read("r", "a", "op", "input-0", None, None))
    )
    Seq("", "not json", "null", "[]", """{"value":"initial"}""").foreach { text =>
      withClue(s"$text: ") { graphOf(text) shouldBe Graph(Nil, Nil, Nil, Nil, Nil, Nil) }
    }
  }

  "A copy with new ids" should "give each node and each read a new id, as the app makes them" in {
    val copy = graphOf(withNewIds(workflow))

    val Seq(scan, udf) = copy.operations.map(_.id)
    scan should fullyMatch regex "CSVFileScan-operator-[0-9a-f-]{36}"
    udf should fullyMatch regex "PythonUDFV2-operator-[0-9a-f-]{36}"
    copy.results.map(_.id) shouldBe Seq(s"$scan:output-0", s"$udf:output-0")
    copy.versions.map(_.id).head should fullyMatch regex "version-[0-9a-f-]{36}"
    copy.externalResources.map(_.id).head should fullyMatch regex
      "external-resource-[0-9a-f-]{36}"
    copy.resultVersions.map(_.id).head should fullyMatch regex "result-version-[0-9a-f-]{36}"
    copy.reads.map(_.id).foreach(_ should fullyMatch regex "read-[0-9a-f-]{36}")
    copy.reads.map(_.id).distinct should have size 4
    notesOf(withNewIds(workflow)).head should fullyMatch regex "note-[0-9a-f-]{36}"
  }

  it should "move what names a node with it, and keep everything else" in {
    val copy = graphOf(withNewIds(workflow))
    val Seq(scan, udf) = copy.operations.map(_.id)

    copy.results.map(_.operation) shouldBe Seq(scan, udf)
    copy.reads.map(read => (read.resource, read.operation)) shouldBe Seq(
      (copy.versions.head.id, scan),
      (s"$scan:output-0", udf),
      (copy.externalResources.head.id, udf),
      (copy.resultVersions.head.id, udf)
    )
    // Without the ids, the copy is the workflow.
    withoutIds(json.readTree(withNewIds(workflow))) shouldBe withoutIds(json.readTree(workflow))
    // Each copy has ids of its own.
    graphOf(withNewIds(workflow)).operations.map(_.id) should not be copy.operations.map(_.id)
  }

  it should "leave a reference to no node as it is, and refuse content that is no workflow's" in {
    val dangling =
      """{"operations":[],"reads":[{"id":"r","resource":"gone","operation":"op","port":"input-0"}]}"""
    graphOf(withNewIds(dangling)).reads.map(read => (read.resource, read.operation)) shouldBe
      Seq(("gone", "op"))
    graphOf(withNewIds("{}")) shouldBe Graph(Nil, Nil, Nil, Nil, Nil, Nil)
    Seq("", "not json", "[]", "null").foreach { text =>
      withClue(s"$text: ") {
        an[IllegalArgumentException] should be thrownBy withNewIds(text)
      }
    }
  }

  "Two workflows" should "be the same but for places when only their nodes' places differ" in {
    val moved = json.readTree(workflow).deepCopy[ObjectNode]()
    Seq("versions", "externalResources", "results", "operations", "notes").foreach { list =>
      moved.withArray(list).elements().asScala.foreach {
        case node: ObjectNode => node.putObject("position").put("x", 999).put("y", 1)
        case _                =>
      }
    }
    sameButPlaces(json.readTree(workflow), moved) shouldBe true

    // The room keeps the nodes and the reads in an order of its own: another order is no change.
    val reordered = moved.deepCopy[ObjectNode]()
    Seq("versions", "results", "operations", "reads").foreach { list =>
      val reversed = reordered.withArray(list).elements().asScala.toSeq.reverse
      reordered.putArray(list).addAll(reversed.asJava)
    }
    reordered.withArray("operations").get(0) should not be moved.withArray("operations").get(0)
    sameButPlaces(json.readTree(workflow), reordered) shouldBe true

    val renamed = moved.deepCopy()
    renamed.withArray("operations").get(1).asInstanceOf[ObjectNode].put("name", "Tally")
    sameButPlaces(json.readTree(workflow), renamed) shouldBe false

    // A setting of an operation named position is no place.
    val set = json.readTree(workflow).deepCopy[ObjectNode]()
    set
      .withArray("operations")
      .get(0)
      .get("settings")
      .asInstanceOf[ObjectNode]
      .put("position", "top")
    sameButPlaces(json.readTree(workflow), set) shouldBe false
  }

  private def notesOf(content: String): Seq[String] =
    json.readTree(content).path("notes").elements().asScala.map(_.path("id").asText()).toSeq

  // The content with every id and every reference to one taken out.
  private def withoutIds(content: JsonNode): ObjectNode = {
    val copy = content.deepCopy[ObjectNode]()
    Seq(
      "versions",
      "externalResources",
      "results",
      "resultVersions",
      "operations",
      "reads",
      "notes"
    ).foreach { list =>
      copy.withArray(list).elements().asScala.foreach {
        case node: ObjectNode => Seq("id", "operation", "resource").foreach(node.remove)
        case _                =>
      }
    }
    copy
  }
}
