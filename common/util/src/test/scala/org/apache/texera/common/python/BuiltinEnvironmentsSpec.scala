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
package org.apache.texera.common.python

import org.scalatest.flatspec.AnyFlatSpec
import org.scalatest.matchers.should.Matchers

class BuiltinEnvironmentsSpec extends AnyFlatSpec with Matchers {

  "PythonRuntime" should "hold amber/requirements.txt as canonical lines, and name them by their digest" in {
    PythonRuntime.requirements should contain allOf ("numpy==2.1.0", "pandas==2.2.3", "pyarrow==23.0.1")
    // amber's spelling is normalized: SQLAlchemy, typing_extensions.
    PythonRuntime.requirements should contain allOf ("sqlalchemy==2.0.51", "typing-extensions==4.14.1")
    PythonRuntime.requirements shouldBe PythonRuntime.requirements.sorted
    PythonRuntime.digest shouldBe PythonRequirements.digest(PythonRuntime.requirements)
    PythonRuntime.digest should fullyMatch regex "[0-9a-f]{64}"
  }

  "BuiltinEnvironments" should "read every list of amber/environments, Default first" in {
    BuiltinEnvironments.all.map(_.key) shouldBe
      Seq("default", "hugging-face", "plotting", "reddit", "scikit-learn")
    val default = BuiltinEnvironments.get(BuiltinEnvironments.Default).get
    default.name shouldBe "Default"
    default.python shouldBe Some("3.12")
    default.base shouldBe None
    default.requirements shouldBe empty
  }

  it should "base every other environment on Default, with what it adds and no Python of its own" in {
    for (environment <- BuiltinEnvironments.all.filterNot(_.key == BuiltinEnvironments.Default)) {
      environment.base shouldBe Some(BuiltinEnvironments.Default)
      environment.python shouldBe None
      environment.requirements should not be empty
    }
    BuiltinEnvironments.get("plotting").get.requirements should contain("plotly==5.24.1")
    BuiltinEnvironments.get("hugging-face").get.gpu shouldBe true
    BuiltinEnvironments.get("reddit").get.gpu shouldBe false
  }

  it should "keep the operators' keys in step with the lists" in {
    Seq(
      BuiltinEnvironments.Default,
      BuiltinEnvironments.Plotting,
      BuiltinEnvironments.ScikitLearn,
      BuiltinEnvironments.HuggingFace,
      BuiltinEnvironments.Reddit
    ).foreach(key => BuiltinEnvironments.get(key) should not be empty)
  }

  "BuiltinEnvironments.parse" should "refuse a list whose requirements pip may not read" in {
    the[IllegalStateException] thrownBy BuiltinEnvironments.parse(
      "broken",
      "# name: Broken\n# base: default\nnumpy; os_name == 'nt'\n"
    ) should have message
      "amber/environments/broken.txt: Package \"numpy; os_name \" is not valid: it contains ';'."
  }

  it should "refuse a Default with a base, and another environment with a Python of its own" in {
    an[IllegalStateException] should be thrownBy
      BuiltinEnvironments.parse("default", "# name: Default\n# base: plotting\n# python: 3.12\n")
    an[IllegalStateException] should be thrownBy
      BuiltinEnvironments.parse("plotting", "# name: Plotting\n# base: default\n# python: 3.13\n")
  }

  "BuiltinEnvironments.inOrder" should "put each environment after its base, and refuse a missing base" in {
    def environment(key: String, base: Option[String]) =
      BuiltinEnvironment(
        key,
        key,
        "",
        base,
        if (base.isEmpty) Some("3.12") else None,
        Nil,
        gpu = false
      )
    BuiltinEnvironments
      .inOrder(
        Seq(
          environment("nlp", Some("torch")),
          environment("torch", Some("default")),
          environment("default", None)
        )
      )
      .map(_.key) shouldBe Seq("default", "torch", "nlp")
    an[IllegalStateException] should be thrownBy BuiltinEnvironments.inOrder(
      Seq(environment("default", None), environment("nlp", Some("missing")))
    )
  }
}
