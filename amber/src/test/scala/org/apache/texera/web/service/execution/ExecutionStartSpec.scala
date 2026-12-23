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

package org.apache.texera.web.service.execution

import org.apache.texera.amber.core.executor.{InputFile, OpExecWithClassName, OperatorInputs}
import org.apache.texera.amber.core.storage.VFSURIFactory
import org.apache.texera.amber.core.tuple.{AttributeType, Schema}
import org.apache.texera.amber.core.virtualidentity.{
  ExecutionIdentity,
  OperatorIdentity,
  PhysicalOpIdentity,
  WorkflowIdentity
}
import org.apache.texera.amber.core.workflow.{
  CachedResult,
  ExecutionMode,
  ExecutionPlan,
  GlobalPortIdentity,
  OutputPort,
  PhysicalOp,
  PhysicalPlan,
  PhysicalPlanCodec,
  PortIdentity,
  ReplaySource,
  WorkflowContext,
  WorkflowSettings
}
import org.scalatest.flatspec.AnyFlatSpec
import org.scalatest.matchers.should.Matchers

import java.net.URI

/**
  * The checks a computing unit makes of the plan a request to start an execution carries, before
  * it starts it: every refusal of [[ExecutionStart.check]], in its words. The plans are encoded
  * here, as the Dashboard service encodes them.
  */
class ExecutionStartSpec extends AnyFlatSpec with Matchers {

  private val wid = 9751L
  private val eid = 975001L
  private val uid = 9752
  private val ownWarehouse = s"user-$uid-3"

  /** What executions' replay logs are resolved against on the unit of the checks below. */
  private val logRoot = new URI("file:///var/texera/replay-logs/")

  /** A source of one string column, of `workflow`'s execution `execution`. */
  private def source(name: String, workflow: Long = wid, execution: Long = eid): PhysicalOp =
    PhysicalOp
      .sourcePhysicalOp(
        PhysicalOpIdentity(OperatorIdentity(name), "main"),
        WorkflowIdentity(workflow),
        ExecutionIdentity(execution),
        OpExecWithClassName("unused")
      )
      .copy(outputPorts =
        Map(
          PortIdentity() -> (
            OutputPort(),
            List.empty,
            Right(Schema().add("line", AttributeType.STRING))
          )
        )
      )

  /** The output port of the source `name`. */
  private def portOf(name: String): GlobalPortIdentity =
    GlobalPortIdentity(PhysicalOpIdentity(OperatorIdentity(name), "main"), PortIdentity())

  /** Where execution `execution` of `workflow` stores the port of source `name`. */
  private def storedBy(
      execution: Long,
      name: String = "lines",
      workflow: Long = wid,
      warehouse: Option[String] = None
  ): URI =
    VFSURIFactory.createPortBaseURI(
      WorkflowIdentity(workflow),
      ExecutionIdentity(execution),
      portOf(name),
      warehouse
    )

  /**
    * The plan of a run of the sources `reads` names, each with the files it reads, as the
    * Dashboard writes it: of `lines` alone, which reads none, unless a case gives others.
    *
    * @param saved where the plan reads the saved result of a source from, three rows each
    * @param loop  whether the sources start a loop
    */
  private def planText(
      workflow: Long = wid,
      execution: Long = eid,
      warehouse: Option[String] = None,
      reads: Map[String, Seq[InputFile]] = Map("lines" -> Seq.empty),
      replay: Option[URI] = None,
      replayLog: Option[URI] = None,
      saved: Map[String, URI] = Map.empty,
      loop: Boolean = false
  ): String =
    PhysicalPlanCodec.toJson(
      PhysicalPlanCodec.encode(
        ExecutionPlan(
          new WorkflowContext(
            WorkflowIdentity(workflow),
            ExecutionIdentity(execution),
            WorkflowSettings(dataTransferBatchSize = 77, executionMode = ExecutionMode.PIPELINED),
            warehouse = warehouse,
            matchedResults = saved.map {
              case (name, location) => portOf(name) -> CachedResult(location, Some(3L))
            }
          ),
          PhysicalPlan(
            reads.map {
              case (name, files) =>
                source(name, workflow, execution)
                  .withStorageLocations(warehouse)
                  .withInputs(OperatorInputs(files = files))
                  .withIsLoopStart(loop)
            }.toSet,
            Set.empty
          ),
          replay = replay.map(ReplaySource(ExecutionIdentity(execution - 1), _, "interaction-1")),
          replayLog = replayLog
        )
      )
    )

  private def check(
      plan: String = planText(),
      user: Int = uid,
      warehousesEnabled: Boolean = true,
      replayLogRoot: Option[URI] = Some(logRoot)
  ): Either[String, ExecutionPlan] =
    ExecutionStart.check(
      plan,
      user,
      warehousesEnabled,
      replayLogRoot
    )

  /** The file `name` as a plan's operator reads it: at its place in the file space. */
  private def file(name: String): InputFile = InputFile(name, s"datasets/7/3/$name")

  // --- the plan, and whose it is ---

  "ExecutionStart.check" should "read the plan of the execution, with its context, in the default warehouse or the user's own" in {
    val plan = check().getOrElse(fail("refused"))
    plan.context.workflowId shouldBe WorkflowIdentity(wid)
    plan.context.executionId shouldBe ExecutionIdentity(eid)
    plan.context.workflowSettings.dataTransferBatchSize shouldBe 77
    plan.context.warehouse shouldBe None
    plan.plan.operators.map(_.id) shouldBe Set(
      PhysicalOpIdentity(OperatorIdentity("lines"), "main")
    )

    val inOwnWarehouse =
      check(planText(warehouse = Some(ownWarehouse))).getOrElse(fail("refused"))
    inOwnWarehouse.context.warehouse shouldBe Some(ownWarehouse)
  }

  it should "refuse a request that carries no plan" in {
    Seq(null, "", "  \n").foreach { plan =>
      withClue(s"[$plan]: ") {
        check(plan) shouldBe Left("The request carries no plan.")
      }
    }
  }

  it should "refuse a plan it cannot read, in the codec's words" in {
    check("not a plan").left.getOrElse(fail("read")) should startWith("The plan is not JSON")
    // A plan in a format this unit does not read yet is refused for its format, whatever it
    // holds that this unit does not know.
    val nextFormat = planText().replaceFirst(
      s""""formatVersion": ${PhysicalPlanCodec.FormatVersion},""",
      s""""formatVersion": ${PhysicalPlanCodec.FormatVersion + 1}, "aFieldOfTheNextFormat": 1,"""
    )
    nextFormat should not be planText()
    check(nextFormat) shouldBe Left(
      s"The plan is in format version ${PhysicalPlanCodec.FormatVersion + 1}, but this reader " +
        s"reads version ${PhysicalPlanCodec.FormatVersion}."
    )
  }

  it should "read whichever execution, of whichever workflow, the plan names: the request names none beside it" in {
    check(planText(execution = eid + 1)).map(_.context.executionId) shouldBe
      Right(ExecutionIdentity(eid + 1))
    check(planText(workflow = wid + 1)).map(_.context.workflowId) shouldBe
      Right(WorkflowIdentity(wid + 1))
  }

  it should "refuse a plan that writes into another user's warehouse, before it asks whether warehouses are on" in {
    Seq(
      s"user-${uid + 1}-3",
      s"user-${uid}7-3", // another user, whose id starts with this one's
      s"user-$uid-",
      s"user-$uid-3x",
      "shared",
      s"user-$uid"
    ).foreach { warehouse =>
      withClue(s"$warehouse: ") {
        Seq(true, false).foreach { enabled =>
          check(planText(warehouse = Some(warehouse)), warehousesEnabled = enabled) shouldBe
            Left("The plan writes into another user's warehouse.")
        }
      }
    }
  }

  it should "refuse a plan that writes into the user's own warehouse while per-user warehouses are disabled" in {
    check(planText(warehouse = Some(ownWarehouse)), warehousesEnabled = false) shouldBe
      Left(
        s"Execution $eid writes into warehouse '$ownWarehouse', and per-user warehouses are " +
          "disabled in this deployment."
      )
    // The default warehouse is written into either way.
    check(warehousesEnabled = false).isRight shouldBe true
  }

  // --- the files it reads ---

  it should "pass a plan with the files its operators read, each at its place, and one that reads none" in {
    // Whether the unit has the files is not asked here: nothing is read, and a plan does not
    // grow old. An operator that is not given its file says so when it opens it.
    val reads = Map(
      "lines" -> Seq(file("a.csv")),
      "numbers" -> Seq(file("b.csv"), file("c.csv"))
    )
    val plan = check(planText(reads = reads)).getOrElse(fail("refused"))
    plan.plan.operators.map(_.inputs) shouldBe
      Set(OperatorInputs(files = reads("lines")), OperatorInputs(files = reads("numbers")))
    plan.plan.inputPlaces shouldBe
      Seq("datasets/7/3/a.csv", "datasets/7/3/b.csv", "datasets/7/3/c.csv")
    check().map(_.plan.operators.map(_.inputs)) shouldBe
      Right(Set(OperatorInputs.defaultInstance))
  }

  it should "refuse a plan that names a file by what is no place in the file space, in the codec's words" in {
    // The Dashboard service writes no such plan, and its writer refuses one: each is the text
    // of a plan it writes, with the place of the file changed.
    val honest = planText(reads = Map("lines" -> Seq(file("a.csv"))))
    Seq(
      "../../../etc/passwd",
      "/etc/passwd",
      "datasets/7/3/../../8/1/a.csv",
      "mounts/42/datasets/7/3/a.csv",
      "environments/1/1/cpu/bin/python",
      "http://texera-rustfs:9000/texera-dataset/a.csv"
    ).foreach { place =>
      withClue(s"$place: ") {
        val changed = honest.replace("datasets/7/3/a.csv", place)
        changed should not be honest
        check(changed) shouldBe Left(
          s"The file a.csv of operator lines-main is at '$place', which is not the place of a " +
            "file of a dataset or of a model in the file space."
        )
      }
    }
    check(honest.replace("datasets/7/3/a.csv", "")) shouldBe
      Left("The file a.csv of operator lines-main does not say where it is kept.")
  }

  // --- the replay logs ---

  it should "pass a plan that replays and writes replay logs where this unit keeps them" in {
    // As the Dashboard names an execution's log, and in the other spelling of the same place.
    val replayed = logRoot.resolve(s"$wid/${eid - 1}/")
    val written = new URI(s"file:/var/texera/replay-logs/$wid/$eid/")
    val plan = check(planText(replay = Some(replayed), replayLog = Some(written)))
      .getOrElse(fail("refused"))
    plan.replay.map(_.logLocation) shouldBe Some(replayed)
    plan.replayLog shouldBe Some(written)

    // A root that names no directory is resolved against as the Dashboard resolves against it.
    val noSlash = new URI("file:///var/texera/replay-logs")
    check(
      planText(replayLog = Some(noSlash.resolve(s"$wid/$eid/"))),
      replayLogRoot = Some(noSlash)
    ).isRight shouldBe true
    // A plan that names no replay log needs the unit to keep none.
    check(replayLogRoot = None).isRight shouldBe true
  }

  it should "refuse a plan that replays, or writes, a replay log anywhere else" in {
    // Each with how the refusal names it: without a query, which may hold a secret.
    val elsewhere = Seq(
      "file:///etc/texera/" -> "file:/etc/texera/",
      // a directory beside the unit's, whose name starts as its name does
      "file:///var/texera/replay-logs-old/1/2/" -> "file:/var/texera/replay-logs-old/1/2/",
      // a path that steps out of the unit's directory, plainly and escaped
      "file:///var/texera/replay-logs/../secrets/" -> "file:/var/texera/replay-logs/../secrets/",
      "file:///var/texera/replay-logs/%2e%2e/secrets/" ->
        "file:/var/texera/replay-logs/../secrets/",
      // the same path on another host, in another scheme, and with more than a path
      "file://another-host/var/texera/replay-logs/1/2/" ->
        "file://another-host/var/texera/replay-logs/1/2/",
      "hdfs://namenode:8020/var/texera/replay-logs/1/2/" ->
        "hdfs://namenode:8020/var/texera/replay-logs/1/2/",
      "file:///var/texera/replay-logs/1/2/?version=3" -> "file:/var/texera/replay-logs/1/2/",
      "http://169.254.169.254/latest/meta-data/" -> "http://169.254.169.254/latest/meta-data/"
    )
    elsewhere.foreach {
      case (log, shown) =>
        withClue(s"$log: ") {
          check(planText(replay = Some(new URI(log)))) shouldBe Left(
            s"The plan replays the log at $shown, outside where this computing unit keeps " +
              "replay logs."
          )
          check(planText(replayLog = Some(new URI(log)))) shouldBe Left(
            s"The plan writes its replay log to $shown, outside where this computing unit " +
              "keeps replay logs."
          )
        }
    }
  }

  it should "refuse a plan that names a replay log on a unit that keeps none" in {
    val log = Some(logRoot.resolve(s"$wid/$eid/"))
    val shown = s"file:/var/texera/replay-logs/$wid/$eid/"
    check(planText(replay = log), replayLogRoot = None) shouldBe
      Left(s"The plan replays the log at $shown, and this computing unit keeps no replay logs.")
    check(planText(replayLog = log), replayLogRoot = None) shouldBe Left(
      s"The plan writes its replay log to $shown, and this computing unit keeps no replay logs."
    )
  }

  // --- saved results ---

  it should "pass a plan that reads what an earlier execution of its workflow saved, in whichever warehouse that execution wrote into" in {
    check(planText(saved = Map("lines" -> storedBy(eid - 1))))
      .map(_.context.matchedResults) shouldBe
      Right(Map(portOf("lines") -> CachedResult(storedBy(eid - 1), Some(3L))))

    def readOf(warehouse: Option[String], saved: URI): Either[String, Seq[URI]] =
      check(planText(warehouse = warehouse, saved = Map("lines" -> saved)))
        .map(_.context.matchedResults.values.map(_.storageUri).toSeq)
    val inOwnWarehouse = storedBy(1, warehouse = Some(ownWarehouse))
    readOf(Some(ownWarehouse), inOwnWarehouse) shouldBe Right(Seq(inOwnWarehouse))
    // A version of a result its workflow keeps is read by whoever runs the workflow, whichever
    // warehouse the run that made it wrote into (design/workflow-graph.md, step 3): the user's
    // own from the shared one, the shared one from the user's own, and another user's.
    val inAnotherUsers = storedBy(eid - 1, warehouse = Some(s"user-${uid + 1}-1"))
    Seq(
      None -> inOwnWarehouse,
      Some(ownWarehouse) -> storedBy(eid - 1),
      Some(ownWarehouse) -> inAnotherUsers
    ).foreach {
      case (warehouse, saved) =>
        withClue(s"$saved, read by a plan of $warehouse: ") {
          readOf(warehouse, saved) shouldBe Right(Seq(saved))
        }
    }
  }

  it should "refuse a plan that reads a saved result anywhere but where an earlier execution of its workflow stored that port" in {
    // The Dashboard service writes no such plan, and its writer refuses one: each is the text
    // of a plan it writes, with the location of the saved result changed.
    val honest = storedBy(eid - 1).toString
    val text = planText(saved = Map("lines" -> storedBy(eid - 1)))
    text should include(s""""$honest"""")
    def reading(location: String): String = text.replace(s""""$honest"""", s""""$location"""")
    def refusalOf(location: String): String =
      check(reading(location)).left.getOrElse(fail(s"a plan that reads $location passed"))
    val what = "The plan reads the saved result of output port 0 of operator lines-main at"

    Seq(
      storedBy(eid - 1, workflow = wid + 1), // another workflow's
      storedBy(eid), // the execution's own, which holds nothing yet
      storedBy(eid + 1), // a later execution's
      storedBy(0),
      storedBy(eid - 1, name = "other"), // another port's
      // more than the port's location: the result table itself, and a table beside it
      VFSURIFactory.resultURI(storedBy(eid - 1)),
      new URI(s"$honest/more")
    ).foreach { location =>
      withClue(s"$location: ") {
        refusalOf(location.toString) shouldBe
          s"$what '$location', which is not that port's location in an earlier execution of " +
            s"workflow $wid."
      }
    }
    // No table of the lake at all.
    Seq(
      "s3://another-bucket/results/lines",
      "file:///etc/passwd",
      "http://169.254.169.254/latest/meta-data/",
      "vfs:///wid/9751/globalportid/lines"
    ).foreach { location =>
      withClue(s"$location: ") {
        refusalOf(location) should startWith(
          s"$what '$location', which is not the location of a port"
        )
      }
    }
    Seq("mailto:someone@example.com", "relative/location").foreach { location =>
      withClue(s"$location: ") {
        refusalOf(location) shouldBe s"$what '$location', which is not the location of a port."
      }
    }
  }

  it should "refuse a plan that reads saved results and has a loop, replays, or writes a replay log" in {
    val saved = Map("lines" -> storedBy(eid - 1))
    def refusal(reason: String): Left[String, ExecutionPlan] =
      Left(
        s"The plan reads the saved results of earlier executions, and $reason: such an " +
          "execution computes every result itself."
      )

    check(planText(saved = saved, loop = true)) shouldBe refusal("has a loop")
    check(
      planText(saved = saved, replay = Some(logRoot.resolve(s"$wid/${eid - 1}/")))
    ) shouldBe refusal("replays a log")
    check(
      planText(saved = saved, replayLog = Some(logRoot.resolve(s"$wid/$eid/")))
    ) shouldBe refusal("writes a replay log")
    // Each is a plan the unit takes when it reads no saved result.
    check(planText(loop = true)).isRight shouldBe true
    check(planText(replayLog = Some(logRoot.resolve(s"$wid/$eid/")))).isRight shouldBe true
  }

  // --- the execution a plan names, for the answer to a start that is not done ---

  "ExecutionStart.executionNamedBy" should "say which execution a plan's text names, without checking the plan" in {
    ExecutionStart.executionNamedBy(planText()) shouldBe Some(eid)
    ExecutionStart.executionNamedBy(planText(execution = eid + 1)) shouldBe Some(eid + 1)
    // A plan the start refuses still says whose it is.
    val refused = planText(workflow = wid + 1, warehouse = Some("shared"))
    check(refused).isLeft shouldBe true
    ExecutionStart.executionNamedBy(refused) shouldBe Some(eid)
  }

  it should "say none for a text that reads as no plan, or as a plan that names none" in {
    Seq(null, "", "  \n", "not a plan", "[]", "{}").foreach { text =>
      withClue(s"[$text]: ") {
        ExecutionStart.executionNamedBy(text) shouldBe None
      }
    }
    // A plan in a format this unit does not read names nothing it can go by.
    ExecutionStart.executionNamedBy(
      planText().replaceFirst(
        s""""formatVersion": ${PhysicalPlanCodec.FormatVersion},""",
        s""""formatVersion": ${PhysicalPlanCodec.FormatVersion + 1},"""
      )
    ) shouldBe None
  }

  // --- withoutSecrets ---

  "ExecutionStart.withoutSecrets" should "keep the scheme, host, port and path of a URI, and drop its query" in {
    val token = "eyJhbGciOiJIUzI1NiJ9.eyJzdWIiOiJ0ZXhlcmEifQ.c2lnbmF0dXJl"
    ExecutionStart.withoutSecrets(
      new URI(
        s"ws://localhost:8085/wsapi/workflow-websocket?wid=12&uid=1&cuid=3&access-token=$token"
      )
    ) shouldBe new URI("ws://localhost:8085/wsapi/workflow-websocket")
    ExecutionStart.withoutSecrets(
      new URI(s"wss://texera.example/wsapi/workflow-websocket?access-token=$token#$token")
    ) shouldBe new URI("wss://texera.example/wsapi/workflow-websocket")
    // Escapes in the path stay as they were.
    ExecutionStart.withoutSecrets(new URI("ws://[::1]:8080/a%20b?x=1")) shouldBe
      new URI("ws://[::1]:8080/a%20b")
  }

  it should "drop user info, and keep nothing of a URI that is not hierarchical" in {
    ExecutionStart.withoutSecrets(new URI("ws://user:secret@host/path")) shouldBe
      new URI("ws://host/path")
    // An authority that names no host keeps what follows its user info.
    ExecutionStart.withoutSecrets(new URI("x://user:secret@not_a_host/path")) shouldBe
      new URI("x://not_a_host/path")
    ExecutionStart.withoutSecrets(new URI("mailto:secret@example.com")) shouldBe
      new URI("")
    ExecutionStart.withoutSecrets(null) shouldBe new URI("")
  }
}
