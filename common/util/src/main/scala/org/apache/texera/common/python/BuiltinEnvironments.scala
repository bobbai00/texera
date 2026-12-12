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

/**
  * An environment that comes with Texera, as amber/environments/<key>.txt describes it: the
  * Resource Catalog Service makes it, owned by the system account and public, when it starts, and
  * adds a version when the list changes. A built-in operator names the one it needs by its key.
  *
  * @param key          what operators and the database call it: `default`, `plotting`
  * @param base         the key of the built-in environment it is based on; None for Default
  * @param python       the Python Default brings, as uv names it; None for every other
  * @param requirements what it adds, as canonical requirement lines, sorted
  * @param gpu          whether it is built for GPUs as well as for CPUs
  */
final case class BuiltinEnvironment(
    key: String,
    name: String,
    description: String,
    base: Option[String],
    python: Option[String],
    requirements: Seq[String],
    gpu: Boolean
)

/** The environments that come with Texera, read from amber/environments. */
object BuiltinEnvironments {

  /** The key of Default, which every environment is based on. */
  final val Default = "default"

  /** The key of the environment the visualization operators need. */
  final val Plotting = "plotting"

  /** The key of the environment the machine learning operators need. */
  final val ScikitLearn = "scikit-learn"

  /** The key of the environment the Hugging Face operators need. */
  final val HuggingFace = "hugging-face"

  /** The key of the environment the Reddit search operator needs. */
  final val Reddit = "reddit"

  /** Every built-in environment, each after the one it is based on: Default first. */
  lazy val all: Seq[BuiltinEnvironment] = {
    val keys = PythonRuntime.requirementLines(PythonRuntime.resource("builtin/index.txt"))
    inOrder(keys.map(key => parse(key, PythonRuntime.resource(s"builtin/$key.txt"))))
  }

  def get(key: String): Option[BuiltinEnvironment] = all.find(_.key == key)

  /**
    * One environment from its file: `# name:`, `# description:`, `# base:`, `# python:` and
    * `# gpu:` comment lines, and its requirements, one per line.
    */
  private[python] def parse(key: String, text: String): BuiltinEnvironment = {
    val fields = text.linesIterator
      .map(_.trim)
      .collect {
        case line if line.startsWith("#") && line.drop(1).trim.matches("[a-z]+:.*") =>
          val field = line.drop(1).trim
          val colon = field.indexOf(':')
          field.take(colon) -> field.drop(colon + 1).trim
      }
      .toMap
    def refuse(problem: String): Nothing =
      throw new IllegalStateException(s"amber/environments/$key.txt: $problem")
    val base = fields.get("base").filter(_.nonEmpty)
    val python = fields.get("python").filter(_.nonEmpty)
    if (key == Default && (base.nonEmpty || python.isEmpty))
      refuse("Default is based on no environment and names its Python")
    if (key != Default && (base.isEmpty || python.nonEmpty))
      refuse("an environment other than Default names its base, and no Python of its own")
    BuiltinEnvironment(
      key = key,
      name = fields.getOrElse("name", refuse("it has no name")),
      description = fields.getOrElse("description", ""),
      base = base,
      python = python,
      requirements = PythonRequirements
        .canonicalLines(PythonRuntime.requirementLines(text))
        .fold(refuse, identity),
      gpu = fields.get("gpu").exists(_.equalsIgnoreCase("true"))
    )
  }

  /** The environments, each after its base; refuses a base that is not among them, or a cycle. */
  private[python] def inOrder(environments: Seq[BuiltinEnvironment]): Seq[BuiltinEnvironment] = {
    val byKey = environments.map(environment => environment.key -> environment).toMap
    val ordered = scala.collection.mutable.LinkedHashMap.empty[String, BuiltinEnvironment]
    def visit(environment: BuiltinEnvironment, path: List[String]): Unit =
      if (!ordered.contains(environment.key)) {
        if (path.contains(environment.key))
          throw new IllegalStateException(
            s"amber/environments: ${(environment.key :: path).reverse.mkString(" -> ")} is a cycle"
          )
        environment.base.foreach { key =>
          visit(
            byKey.getOrElse(
              key,
              throw new IllegalStateException(
                s"amber/environments/${environment.key}.txt: it is based on $key, which is not there"
              )
            ),
            environment.key :: path
          )
        }
        ordered.put(environment.key, environment)
      }
    environments
      .sortBy(environment => (environment.key != Default, environment.key))
      .foreach(visit(_, Nil))
    if (!ordered.contains(Default))
      throw new IllegalStateException("amber/environments has no default.txt")
    ordered.values.toSeq
  }
}
