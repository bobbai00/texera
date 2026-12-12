// Licensed to the Apache Software Foundation (ASF) under one
// or more contributor license agreements.  See the NOTICE file
// distributed with this work for additional information
// regarding copyright ownership.  The ASF licenses this file
// to you under the Apache License, Version 2.0 (the
// "License"); you may not use this file except in compliance
// with the License.  You may obtain a copy of the License at
//
//   http://www.apache.org/licenses/LICENSE-2.0
//
// Unless required by applicable law or agreed to in writing,
// software distributed under the License is distributed on an
// "AS IS" BASIS, WITHOUT WARRANTIES OR CONDITIONS OF ANY
// KIND, either express or implied.  See the License for the
// specific language governing permissions and limitations
// under the License.

import scala.collection.Seq

name := "util"

enablePlugins(JavaAppPackaging)

// Enable semanticdb for Scalafix
ThisBuild / semanticdbEnabled := true
ThisBuild / semanticdbVersion := scalafixSemanticdb.revision

// Manage dependency conflicts by always using the latest revision
ThisBuild / conflictManager := ConflictManager.latestRevision

// Restrict parallel execution of tests to avoid conflicts
Global / concurrentRestrictions += Tags.limit(Tags.Test, 1)

/////////////////////////////////////////////////////////////////////////////
// Compiler Options
/////////////////////////////////////////////////////////////////////////////

// Scala compiler options
Compile / scalacOptions ++= Seq(
  "-feature",                       // Check feature warnings
  "-deprecation",                   // Check deprecation warnings
  "-Ywarn-unused:imports"           // Check for unused imports
)

/////////////////////////////////////////////////////////////////////////////
// Dependencies
/////////////////////////////////////////////////////////////////////////////

// This module is deliberately dependency-free apart from the test framework:
// any module may depend on it, so anything added here reaches the classpath of
// every service that does. Callers pass their own logger in through the hooks
// instead of the module pulling in a logging library.
libraryDependencies ++= Seq(
  "org.scalatest" %% "scalatest" % "3.2.15" % Test // ScalaTest (for unit tests)
)

// amber's Python lists, on the classpath under python-environments/ (PythonRuntime,
// BuiltinEnvironments): pyamber's own packages, amber/requirements.txt, as runtime.txt, and the
// built-in environments, amber/environments/<key>.txt, under builtin/ with an index of their keys.
// Every service reads the same lists, so they agree on the runtime and on what each built-in
// environment holds.
Compile / resourceGenerators += Def.task {
  val amber = (ThisBuild / baseDirectory).value / "amber"
  val out = (Compile / resourceManaged).value / "python-environments"
  val builtins = (amber / "environments" * "*.txt").get.sortBy(_.getName)
  val copies = (amber / "requirements.txt" -> out / "runtime.txt") +:
    builtins.map(file => file -> out / "builtin" / file.getName)
  IO.copy(copies, overwrite = true, preserveLastModified = true, preserveExecutable = false)
  val index = out / "builtin" / "index.txt"
  IO.write(index, builtins.map(_.getName.stripSuffix(".txt")).mkString("", "\n", "\n"))
  copies.map(_._2) :+ index
}.taskValue
