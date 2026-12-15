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

name := "file-space"

// `FileSpace/stage` makes bin/file-space, the conformance check as a command: it is run on a
// machine, or copied into an image and run in a pod, against the folder a filesystem gives.
enablePlugins(JavaAppPackaging)
Compile / mainClass := Some("org.apache.texera.filespace.ConformanceCheck")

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

// The module speaks java.nio.file: it knows no storage product. Its two libraries read the
// archive of a build, at the versions the engine already takes them at, as they reach the
// classpath of every service that mounts the file space.
libraryDependencies ++= Seq(
  "org.apache.commons" % "commons-compress" % "1.27.1", // tar
  "com.github.luben" % "zstd-jni" % "1.5.6-6",          // zstd
  "com.fasterxml.jackson.core" % "jackson-databind" % "2.18.8", // a version's manifest
  "org.scalatest" %% "scalatest" % "3.2.15" % Test      // ScalaTest (for unit tests)
)
