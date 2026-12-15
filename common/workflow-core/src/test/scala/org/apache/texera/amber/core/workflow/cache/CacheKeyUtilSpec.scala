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

package org.apache.texera.amber.core.workflow.cache

import org.apache.texera.amber.core.executor.{
  FileListing,
  InputFile,
  InputVersion,
  OpExecInitInfo,
  OpExecWithCode,
  OperatorInputs
}
import org.apache.texera.amber.core.virtualidentity.{
  ExecutionIdentity,
  OperatorIdentity,
  PhysicalOpIdentity,
  WorkflowIdentity
}
import org.apache.texera.amber.core.workflow.{
  GlobalPortIdentity,
  InputPort,
  OutputPort,
  PhysicalLink,
  PhysicalOp,
  PhysicalPlan,
  PortIdentity,
  BoundEnvironment,
  EnvironmentBuild,
  PythonEnvironmentRef
}
import org.scalatest.flatspec.AnyFlatSpec
import org.scalatest.matchers.should.Matchers

/**
  * Unit tests for [[CacheKeyUtil]]. These live in the workflow-core module, next
  * to the code under test, and build a `PhysicalPlan` directly (no engine test
  * helpers), so the cache-key logic is exercised and covered in its own module.
  */
class CacheKeyUtilSpec extends AnyFlatSpec with Matchers {

  private val workflowId = WorkflowIdentity(0L)
  private val executionId = ExecutionIdentity(0L)

  private def opId(name: String): PhysicalOpIdentity =
    PhysicalOpIdentity(OperatorIdentity(name), "main")

  private def physicalOp(name: String): PhysicalOp =
    PhysicalOp
      .oneToOnePhysicalOp(opId(name), workflowId, executionId, OpExecInitInfo.Empty)
      .withInputPorts(List(InputPort(PortIdentity(0))))
      .withOutputPorts(List(OutputPort(PortIdentity(0))))

  private def link(from: String, to: String): PhysicalLink =
    PhysicalLink(opId(from), PortIdentity(0), opId(to), PortIdentity(0))

  private def outputPort(name: String): GlobalPortIdentity =
    GlobalPortIdentity(opId(name), PortIdentity(0), input = false)

  /** The cache key of the named operator's output port, computed from its upstream sub-DAG. */
  private def keyOf(plan: PhysicalPlan, name: String): StorageCacheKey =
    CacheKeyUtil.computeCacheKey(plan.getTransitiveUpstreamSubPlan(opId(name)), outputPort(name))

  /** a -> b -> c */
  private def linearPlan(): PhysicalPlan =
    PhysicalPlan(
      Set(physicalOp("a"), physicalOp("b"), physicalOp("c")),
      Set(link("a", "b"), link("b", "c"))
    )

  "CacheKeyUtil.computeCacheKey" should "be stable for the same sub-DAG and port" in {
    val plan = linearPlan()
    val k1 = keyOf(plan, "b")
    val k2 = keyOf(plan, "b")
    k1.hash shouldEqual k2.hash
    k1.json shouldEqual k2.json
    k1.hash should have length 64
  }

  it should "produce different keys for different ports in the same plan" in {
    val plan = linearPlan()
    keyOf(plan, "b").hash should not equal keyOf(plan, "c").hash
  }

  it should "include only upstream operators, not downstream ones" in {
    val plan = linearPlan()
    val key = keyOf(plan, "b")
    key.json should include(opId("a").toString)
    key.json should not include opId("c").toString
  }

  it should "be stable for a source operator with no upstream" in {
    val plan = linearPlan()
    keyOf(plan, "a").hash shouldEqual keyOf(plan, "a").hash
  }

  it should "change when the upstream structure changes" in {
    val base = linearPlan()
    // b gains a second upstream (x) on a new input port: the upstream sub-DAG of
    // b's output port is now different, so the key must differ.
    val b2 = physicalOp("b")
      .withInputPorts(List(InputPort(PortIdentity(0)), InputPort(PortIdentity(1))))
    val widened = PhysicalPlan(
      Set(physicalOp("a"), physicalOp("x"), b2, physicalOp("c")),
      Set(
        link("a", "b"),
        PhysicalLink(opId("x"), PortIdentity(0), opId("b"), PortIdentity(1)),
        link("b", "c")
      )
    )
    keyOf(base, "b").hash should not equal keyOf(widened, "b").hash
  }

  it should "change the cache key when an upstream operator's exec info changes" in {
    def planWith(code: String): PhysicalPlan =
      PhysicalPlan(
        Set(
          PhysicalOp
            .oneToOnePhysicalOp(opId("a"), workflowId, executionId, OpExecWithCode(code, "python"))
            .withInputPorts(List(InputPort(PortIdentity(0))))
            .withOutputPorts(List(OutputPort(PortIdentity(0))))
        ),
        Set.empty
      )
    keyOf(planWith("def f(t): return t"), "a").hash should not equal
      keyOf(planWith("def f(t): return t + 1"), "a").hash
  }

  it should "ignore output-port attributes that do not change the result (blocking, mode, reuseStorage)" in {
    def planWith(out: OutputPort): PhysicalPlan =
      PhysicalPlan(
        Set(
          PhysicalOp
            .oneToOnePhysicalOp(opId("a"), workflowId, executionId, OpExecInitInfo.Empty)
            .withInputPorts(List(InputPort(PortIdentity(0))))
            .withOutputPorts(List(out))
        ),
        Set.empty
      )
    // blocking (scheduling), reuseStorage (storage), and mode (how the stored result is
    // presented to the UI) do not change the materialized data, so they are intentionally
    // not part of the cache identity.
    val plain = OutputPort(PortIdentity(0))
    val decorated = OutputPort(
      PortIdentity(0),
      blocking = true,
      mode = OutputPort.OutputMode.SET_DELTA,
      reuseStorage = true
    )
    keyOf(planWith(plain), "a").hash shouldEqual keyOf(planWith(decorated), "a").hash
  }

  // ----- what a key holds of one execution: nothing -----

  /** a -> b, as the plan of execution `eid` in `warehouse`: `a` reads `inputs`. */
  private def planOf(
      eid: Long,
      warehouse: Option[String] = None,
      inputs: OperatorInputs = OperatorInputs.defaultInstance,
      change: PhysicalOp => PhysicalOp = identity
  ): PhysicalPlan = {
    def op(name: String): PhysicalOp =
      PhysicalOp
        .oneToOnePhysicalOp(opId(name), workflowId, ExecutionIdentity(eid), OpExecInitInfo.Empty)
        .withInputPorts(List(InputPort(PortIdentity(0))))
        .withOutputPorts(List(OutputPort(PortIdentity(0))))
        .withStorageLocations(warehouse)
    PhysicalPlan(Set(change(op("a").withInputs(inputs)), op("b")), Set(link("a", "b")))
  }

  private val scanned = OperatorInputs(
    files = Seq(
      InputFile("dataset:///7/3/a.csv", place = "datasets/7/3/a.csv"),
      InputFile("dataset:///7/3/b.csv", place = "datasets/7/3/b.csv")
    ),
    listing = Some(FileListing(Seq("/dataset/a@x.io/ds/v1/a.csv"))),
    csvParserMaxColumns = Some(512)
  )

  it should "be the same in every execution of an unchanged plan, wherever each stores its ports" in {
    val first = planOf(eid = 41, inputs = scanned)
    val second = planOf(eid = 42, inputs = scanned)
    // The two plans are of two executions, each storing its ports in a namespace of its own.
    first.getOperator(opId("b")).storageLocation(PortIdentity(0)) should not equal
      second.getOperator(opId("b")).storageLocation(PortIdentity(0))
    Seq("a", "b").foreach { name =>
      withClue(s"operator $name: ") {
        keyOf(first, name) shouldEqual keyOf(second, name)
      }
    }
    // No id of either execution, and no location of a port, is part of what is hashed.
    val json = keyOf(first, "b").json
    json should not include "41"
    json should not include "eid"
    json should not include "vfs:"
    // A warehouse changes where a port is stored, not what it holds.
    keyOf(planOf(eid = 43, warehouse = Some("user-7-1"), inputs = scanned), "b") shouldEqual
      keyOf(first, "b")
  }

  it should "hold each file an upstream operator reads by its name and its place in the file space" in {
    val json = keyOf(planOf(eid = 41, inputs = scanned), "b").json

    json should include(""""name":"dataset:///7/3/a.csv"""")
    json should include(""""place":"datasets/7/3/a.csv"""")
    json should include(""""place":"datasets/7/3/b.csv"""")
  }

  it should "change when the place of a file an upstream operator reads changes, or the file's name does" in {
    val base = keyOf(planOf(eid = 41, inputs = scanned), "b").hash
    def reading(files: Seq[InputFile]): String =
      keyOf(planOf(eid = 41, inputs = scanned.copy(files = files)), "b").hash
    // Another version of the dataset: the same file, under another number, at another place.
    reading(
      Seq(
        InputFile("dataset:///7/4/a.csv", place = "datasets/7/4/a.csv"),
        scanned.files(1)
      )
    ) should not equal base
    // The same name, at the place of another version's file, of another dataset's, of a model's.
    Seq("datasets/7/4/a.csv", "datasets/8/3/a.csv", "models/7/3/a.csv").foreach { place =>
      withClue(s"$place: ") {
        reading(Seq(scanned.files.head.copy(place = place), scanned.files(1))) should
          not equal base
      }
    }
    // One file fewer.
    reading(scanned.files.take(1)) should not equal base
    // The order the files come in is not theirs: a plan names them in the order of their names.
    reading(scanned.files.reverse) shouldEqual base
  }

  it should "change when what a File Lister lists changes, or the column limit a CSV file is read under" in {
    val base = keyOf(planOf(eid = 41, inputs = scanned), "b").hash
    keyOf(
      planOf(
        eid = 41,
        inputs = scanned.copy(listing = Some(FileListing(Seq("/dataset/a@x.io/ds/v2/a.csv"))))
      ),
      "b"
    ).hash should not equal base
    keyOf(planOf(eid = 41, inputs = scanned.copy(listing = None)), "b").hash should not equal base
    keyOf(planOf(eid = 41, inputs = scanned.copy(csvParserMaxColumns = Some(513))), "b").hash should
      not equal base
  }

  it should "change when a version of a dataset or of a model the upstream code reads changes" in {
    def reading(versions: InputVersion*): String =
      keyOf(planOf(eid = 41, inputs = OperatorInputs(versions = versions)), "b").hash
    val dataset = InputVersion("/dataset/a@x.io/ds/v3", "datasets/7/3")
    val model = InputVersion("/model/a@x.io/onset/v1", "models/9/1")
    reading(dataset) should not equal keyOf(planOf(eid = 41), "b").hash
    // Another version of the dataset, another dataset under the name, and a model at the number.
    Seq("datasets/7/4", "datasets/8/3", "models/7/3").foreach { place =>
      withClue(s"$place: ") {
        reading(dataset.copy(place = place)) should not equal reading(dataset)
      }
    }
    // The same version under another name, as after its dataset was renamed.
    reading(dataset.copy(name = "/dataset/a@x.io/renamed/v3")) should not equal reading(dataset)
    reading(dataset, model) should not equal reading(dataset)
    // The order the versions come in is not theirs: a plan names them in the order of their names.
    reading(dataset, model) shouldEqual reading(model, dataset)
  }

  it should "hash an operator that reads files as it did before a plan could name a version" in {
    val json = keyOf(planOf(eid = 41, inputs = scanned), "b").json
    json should not include "\"versions\""
  }

  it should "change with the build an upstream operator runs in, not with its environment's name or version" in {
    // The build's key names everything its Python is made from; two versions that build alike
    // share a build, and so a result.
    def keyIn(environment: BoundEnvironment): String =
      keyOf(
        planOf(
          eid = 41,
          change = _.copy(pythonEnvironment = PythonEnvironmentRef.Bound(environment))
        ),
        "b"
      ).hash
    def build(key: Char) =
      EnvironmentBuild(key.toString * 64, s"1/1/cpu-x86_64-${key.toString * 12}")
    val nlp = BoundEnvironment("nlp", 12, 3, Seq(build('e'), build('d')))
    keyIn(nlp) should not equal keyOf(planOf(eid = 41), "b").hash
    keyIn(nlp) should not equal keyIn(nlp.copy(builds = Seq(build('f'), build('d'))))
    keyIn(nlp) shouldEqual keyIn(nlp.copy(name = "renamed", version = 4))
  }

  it should "change with the environment an upstream operator asks for, before it is bound" in {
    def keyAsking(requested: PythonEnvironmentRef.Requested): String =
      keyOf(planOf(eid = 41, change = _.copy(pythonEnvironment = requested)), "b").hash
    keyAsking(PythonEnvironmentRef.Default) shouldEqual keyOf(planOf(eid = 41), "b").hash
    keyAsking(PythonEnvironmentRef.Requested(picked = Some(12))) should not equal
      keyAsking(PythonEnvironmentRef.Default)
    keyAsking(PythonEnvironmentRef.Requested(required = Some("plotting"))) should not equal
      keyAsking(PythonEnvironmentRef.Requested(required = Some("reddit")))
  }

  it should "hash an operator that reads nothing from outside the execution by its executor and its schemas alone" in {
    // None of these operators has inputs or an environment.
    val json = keyOf(linearPlan(), "c").json
    Seq(
      "inputs",
      "versions",
      "pythonRequirements",
      "environmentBuild",
      "pickedEnvironment",
      "requiredEnvironment"
    ).foreach { field =>
      json should not include s""""$field""""
    }
  }

  "CacheKeyUtil.computeCacheKeys" should "give every output port of a plan the key of its upstream sub-DAG" in {
    val plan = linearPlan()
    val keys = CacheKeyUtil.computeCacheKeys(plan)
    keys.keySet shouldEqual Set("a", "b", "c").map(outputPort)
    Seq("a", "b", "c").foreach(name => keys(outputPort(name)) shouldEqual keyOf(plan, name))
    CacheKeyUtil.computeCacheKeys(PhysicalPlan(Set.empty, Set.empty)) shouldBe empty
  }

  "CacheKeyUtil.isSameComputation" should "treat two keys with the same hash and JSON as a match" in {
    val plan = linearPlan()
    CacheKeyUtil.isSameComputation(keyOf(plan, "b"), keyOf(plan, "b")) shouldBe true
  }

  it should "reject a hash collision by comparing the full JSON" in {
    // Two different computations that hash to the same value (fabricated, since a
    // real SHA-256 collision is infeasible to construct): the JSON differs, so the
    // match is rejected and a cached result is never reused for the wrong port.
    CacheKeyUtil.isSameComputation(
      StorageCacheKey("upstream-A", "same-hash"),
      StorageCacheKey("upstream-B", "same-hash")
    ) shouldBe false
  }

  it should "reject keys with different hashes" in {
    CacheKeyUtil.isSameComputation(
      StorageCacheKey("upstream-A", "hash-1"),
      StorageCacheKey("upstream-A", "hash-2")
    ) shouldBe false
  }
}
