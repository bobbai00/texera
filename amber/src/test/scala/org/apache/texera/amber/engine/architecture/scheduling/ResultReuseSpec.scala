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

package org.apache.texera.amber.engine.architecture.scheduling

import org.apache.texera.amber.core.executor.OpExecInitInfo
import org.apache.texera.amber.core.storage.VFSURIFactory
import org.apache.texera.amber.core.virtualidentity.{
  ExecutionIdentity,
  OperatorIdentity,
  PhysicalOpIdentity,
  WorkflowIdentity
}
import org.apache.texera.amber.core.workflow.{
  CachedResult,
  GlobalPortIdentity,
  InputPort,
  OutputPort,
  PhysicalLink,
  PhysicalOp,
  PhysicalPlan,
  PortIdentity,
  WorkflowContext,
  WorkflowSettings
}
import org.apache.texera.amber.engine.architecture.scheduling.config.{
  InputPortConfig,
  OutputPortConfig
}
import org.apache.texera.amber.engine.common.virtualidentity.util.COORDINATOR
import org.scalatest.flatspec.AnyFlatSpec
import org.scalatest.matchers.should.Matchers

import java.net.URI

/**
  * [[ResultReuse]] on plans built by hand, as the plan of an execution is: every operator lists its
  * own links, and names where each of its ports is stored. Each case also schedules the plan
  * as a computing unit does, handed the saved results [[ResultReuse]] says the execution reads,
  * and holds the schedule against what [[ResultReuse]] said: the service that plans an
  * execution and the unit that executes it must agree on what is read and what is skipped.
  */
class ResultReuseSpec extends AnyFlatSpec with Matchers {

  private val workflowId = WorkflowIdentity(7L)
  private val executionId = ExecutionIdentity(2L)
  // The execution that saved the results.
  private val earlier = ExecutionIdentity(1L)

  private def opId(name: String): PhysicalOpIdentity =
    PhysicalOpIdentity(OperatorIdentity(name), "main")

  private def op(name: String, inputs: Int = 1, outputs: Int = 1): PhysicalOp =
    PhysicalOp
      .oneToOnePhysicalOp(opId(name), workflowId, executionId, OpExecInitInfo.Empty)
      .withInputPorts((0 until inputs).map(i => InputPort(PortIdentity(i))).toList)
      .withOutputPorts((0 until outputs).map(i => OutputPort(PortIdentity(i))).toList)
      .withStorageLocations(None)

  private def source(name: String, outputs: Int = 1): PhysicalOp = op(name, inputs = 0, outputs)

  private def link(from: String, to: String, fromPort: Int = 0, toPort: Int = 0): PhysicalLink =
    PhysicalLink(opId(from), PortIdentity(fromPort), opId(to), PortIdentity(toPort))

  private def planOf(ops: Set[PhysicalOp], links: Set[PhysicalLink]): PhysicalPlan =
    links.foldLeft(PhysicalPlan(ops, Set.empty))(_.addLink(_))

  private def out(name: String, port: Int = 0): GlobalPortIdentity =
    GlobalPortIdentity(opId(name), PortIdentity(port))

  /** What the earlier execution saved of `port`, ten rows of it. */
  private def saved(port: GlobalPortIdentity): (GlobalPortIdentity, CachedResult) =
    port -> CachedResult(VFSURIFactory.createPortBaseURI(workflowId, earlier, port), Some(10L))

  private def savedOf(ports: GlobalPortIdentity*): Map[GlobalPortIdentity, CachedResult] =
    ports.map(saved).toMap

  private def context(
      kept: Set[GlobalPortIdentity],
      matched: Map[GlobalPortIdentity, CachedResult] = Map.empty
  ): WorkflowContext =
    new WorkflowContext(
      workflowId,
      executionId,
      WorkflowSettings(outputPortsNeedingStorage = kept),
      matchedResults = matched
    )

  /** a -> b -> c. */
  private def chain(): PhysicalPlan =
    planOf(Set(source("a"), op("b"), op("c")), Set(link("a", "b"), link("b", "c")))

  /** src -> split, whose port 0 goes to x and port 1 to y. */
  private def split(): PhysicalPlan =
    planOf(
      Set(source("src"), op("split", outputs = 2), op("x"), op("y")),
      Set(link("src", "split"), link("split", "x", fromPort = 0), link("split", "y", fromPort = 1))
    )

  /**
    * What an execution of `plan` that keeps the results of `kept` reuses of `found`, once it is
    * held against the schedule a computing unit makes of the plan when it is handed the saved
    * results the execution reads: the unit skips the same operators, in regions that hold the
    * results read in their place, and its other operators read those results and no other.
    */
  private def reuseOf(
      plan: PhysicalPlan,
      kept: Set[GlobalPortIdentity],
      found: Map[GlobalPortIdentity, CachedResult]
  ): ResultReuse = {
    val reuse = ResultReuse.of(context(kept), plan, found)
    val (schedule, _) =
      new CostBasedScheduleGenerator(context(kept, reuse.read), plan, COORDINATOR).generate()
    val regions = schedule.getRegions
    val (skipped, executed) = regions.partition(_.skipped)

    withClue("the operators the unit skips: ") {
      skipped.flatMap(_.getOperators.map(_.id)).toSet shouldBe reuse.skipped
      executed.flatMap(_.getOperators.map(_.id)).toSet shouldBe
        plan.operators.map(_.id) -- reuse.skipped
    }
    withClue("the saved results the unit's skipped regions stand for: ") {
      skipped
        .flatMap(_.resourceConfig.toSeq.flatMap(_.portConfigs))
        .collect { case (port, config: OutputPortConfig) => port -> config.storageURIBase }
        .toMap shouldBe reuse.read.view.mapValues(_.storageUri).toMap
    }
    withClue("the saved results the unit's operators read through their input ports: ") {
      val readByOperators: Set[URI] = executed
        .flatMap(_.resourceConfig.toSeq.flatMap(_.portConfigs))
        .collect { case (port, InputPortConfig(pairs)) if port.input => pairs.map(_._1) }
        .flatten
        .toSet
      val savedLocations = found.values.map(_.storageUri).toSet
      readByOperators.intersect(savedLocations) should contain theSameElementsAs plan.links
        .filter(link => executed.exists(_.getOperators.exists(_.id == link.toOpId)))
        .map(link => GlobalPortIdentity(link.fromOpId, link.fromPortId))
        .flatMap(reuse.read.get)
        .map(_.storageUri)
    }
    reuse
  }

  "ResultReuse.of" should "reuse nothing where nothing was saved" in {
    ResultReuse.of(context(Set(out("c"))), chain(), Map.empty) shouldBe ResultReuse.Empty
    reuseOf(chain(), Set(out("c")), Map.empty) shouldBe ResultReuse(Map.empty, Set.empty)
  }

  it should "execute no operator when the result the execution keeps was saved" in {
    val reuse = reuseOf(chain(), Set(out("c")), savedOf(out("c")))

    reuse.skipped shouldBe Set(opId("a"), opId("b"), opId("c"))
    reuse.read shouldBe savedOf(out("c"))
  }

  it should "execute what is downstream of the last saved result, and read that result alone" in {
    // The results of a and b were saved: c reads b's, and nothing reads a's.
    val reuse = reuseOf(chain(), Set(out("c")), savedOf(out("a"), out("b")))

    reuse.skipped shouldBe Set(opId("a"), opId("b"))
    reuse.read shouldBe savedOf(out("b"))
  }

  it should "execute an operator whose result was not saved, on the saved result of what it reads" in {
    val reuse = reuseOf(chain(), Set(out("c")), savedOf(out("a")))

    reuse.skipped shouldBe Set(opId("a"))
    reuse.read shouldBe savedOf(out("a"))
  }

  it should "skip an operator whose kept result was saved, though what is upstream of it is executed for a result of its own" in {
    // b's result is kept and was not saved: b is executed, and a for it. c's was saved: c is
    // skipped, and reads nothing of b.
    val reuse = reuseOf(chain(), Set(out("b"), out("c")), savedOf(out("c")))

    reuse.skipped shouldBe Set(opId("c"))
    reuse.read shouldBe savedOf(out("c"))
  }

  it should "read a saved result both for the operators that read it and as a result the execution keeps" in {
    // b's result is kept, as c's is; b's was saved.
    val reuse = reuseOf(chain(), Set(out("b"), out("c")), savedOf(out("b")))

    reuse.skipped shouldBe Set(opId("a"), opId("b"))
    reuse.read shouldBe savedOf(out("b"))
  }

  it should "read the saved result of each port of an operator none of whose ports is to be computed" in {
    val kept = Set(out("x"), out("y"))
    val reuse = reuseOf(split(), kept, savedOf(out("split", 0), out("split", 1)))

    reuse.skipped shouldBe Set(opId("src"), opId("split"))
    reuse.read shouldBe savedOf(out("split", 0), out("split", 1))
  }

  it should "read no saved result of an operator that is executed for another of its ports" in {
    val kept = Set(out("x"), out("y"))
    // Only what the split sends x was saved: it is executed for y, computes its port 0 again, and
    // sends x that.
    val reuse = reuseOf(split(), kept, savedOf(out("split", 0)))

    reuse shouldBe ResultReuse(Map.empty, Set.empty)

    // Of two results the execution keeps, the one that was saved is computed again when its
    // operator is executed for the other.
    val both = Set(out("split", 0), out("split", 1))
    val splitAlone = planOf(Set(source("src"), op("split", outputs = 2)), Set(link("src", "split")))
    reuseOf(splitAlone, both, savedOf(out("split", 0))) shouldBe ResultReuse(Map.empty, Set.empty)
  }

  it should "skip each branch whose result was saved, and execute the others" in {
    val kept = Set(out("x"), out("y"))
    val reuse = reuseOf(split(), kept, savedOf(out("x")))

    // x's result was saved; y's is computed, and the split and its source for it.
    reuse.skipped shouldBe Set(opId("x"))
    reuse.read shouldBe savedOf(out("x"))
  }

  it should "refuse a saved result of a port the plan does not have" in {
    Seq(out("gone"), out("c", 3), GlobalPortIdentity(opId("c"), PortIdentity(), input = true))
      .foreach { port =>
        withClue(s"$port: ") {
          an[IllegalArgumentException] should be thrownBy
            ResultReuse.of(context(Set(out("c"))), chain(), savedOf(port))
        }
      }
  }
}
