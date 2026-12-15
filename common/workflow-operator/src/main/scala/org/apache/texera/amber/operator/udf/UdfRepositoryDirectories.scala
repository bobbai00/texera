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

package org.apache.texera.amber.operator.udf

import org.apache.texera.amber.core.executor.OpExecWithCode
import org.apache.texera.amber.core.workflow.PhysicalOp
import org.apache.texera.amber.operator.udf.java.JavaUdfUiParameterInjector
import org.apache.texera.amber.operator.udf.python.PythonUdfUiParameterInjector
import org.apache.texera.amber.operator.udf.r.RUdfUiParameterInjector
import org.apache.texera.filespace.VersionPlace

import _root_.java.nio.file.Path

/**
  * Gives the code of a UDF the directories of the datasets and models it reads.
  *
  * A plan is made for no computing unit in particular, and each unit has its own folder of the
  * file space, which every one of its machines mounts read-only at one path
  * (design/file-space.md). So a plan's code holds, as the value of a parameter that names a
  * dataset or model, the place in the space of the version it was pinned to
  * ([[UdfUiParameterSupport]]), and the unit that runs the plan puts its folder in front of the
  * place, before a worker is handed the code. The unit was given the version, whole, before it
  * was handed the plan: the directory holds the version's files and nothing else.
  */
object UdfRepositoryDirectories {

  // How the code of each language holds a parameter's value, as its injector writes it.
  private val writtenIn: Map[String, String => String] = Map(
    "python" -> PythonUdfUiParameterInjector.stringExpression,
    "r-tuple" -> RUdfUiParameterInjector.rString,
    "r-table" -> RUdfUiParameterInjector.rString,
    "java" -> JavaUdfUiParameterInjector.stringExpression
  )

  /**
    * `op` with the directory of each version it reads, under `folder`, in the place of the
    * version's place in its code. An operator that reads none is returned as it is.
    *
    * @param folder where the unit has its folder of the file space mounted; None on a unit that
    *               has none
    * @throws IllegalStateException    if `op` reads a version and the unit has no folder
    * @throws IllegalArgumentException if `op` is not a UDF whose code holds the place of each
    *                                  version it reads, or what it reads is at no place of a
    *                                  version: the code is given no directory outside `folder`
    */
  def mountedUnder(folder: Option[Path])(op: PhysicalOp): PhysicalOp =
    if (op.inputs.versions.isEmpty) op
    else {
      val name = op.id.logicalOpId.id
      val places = op.inputs.versions.map(_.place).distinct.sorted
      val unitFolder = folder.getOrElse(
        throw new IllegalStateException(
          s"Operator $name reads datasets or models (${places.mkString(", ")}), and this " +
            "computing unit has no folder of the file space to read them in."
        )
      )
      op.opExecInitInfo match {
        case OpExecWithCode(code, language) if writtenIn.contains(language) =>
          val written = writtenIn(language)
          val mounted = places.foldLeft(code) { (mounting, place) =>
            val version = VersionPlace
              .parse(place)
              .getOrElse(
                throw new IllegalArgumentException(
                  s"Operator $name reads '$place', which is not the place of a version of a " +
                    "dataset or of a model in the file space."
                )
              )
            if (!mounting.contains(written(place))) {
              throw new IllegalArgumentException(
                s"The code of operator $name does not name $place, which its plan says it reads."
              )
            }
            mounting.replace(written(place), written(version.in(unitFolder).toString))
          }
          op.copy(opExecInitInfo = OpExecWithCode(mounted, language))
        case _ =>
          throw new IllegalArgumentException(
            s"Operator $name reads datasets or models (${places.mkString(", ")}), but it is no " +
              "UDF whose code names them."
          )
      }
    }
}
