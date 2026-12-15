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

package org.apache.texera.service.util

import org.apache.texera.filespace.FileSpace

/**
  * The file space as the file service has it: all of it, as one mount, where the versions of
  * datasets and of models are folders (design/file-space.md). The service opens it once, when
  * it starts ([[org.apache.texera.resource.ServiceFileSpace]]), and everything that reads or
  * writes a file of a dataset or of a model takes it from here.
  */
object FileSpaceInstance {

  // The file space, or why this process has none. Set as the service starts, read by its
  // request threads.
  @volatile private var instance: Either[String, FileSpace] =
    Left("The file service has not opened its file space.")

  /**
    * The service's file space.
    *
    * @throws IllegalStateException if the service has opened none, or the process declared
    *                               that it has none: then with the reason it gave
    */
  def getInstance(): FileSpace =
    instance.fold(reason => throw new IllegalStateException(reason), identity)

  /** Makes `space` the service's file space: when the service starts, and in a spec. */
  def replaceInstance(space: FileSpace): Unit = instance = Right(space)

  /**
    * Declares that this process has no file space: [[getInstance]] fails with `reason` from
    * then on. A spec declares it when it removes the folder its file space was in, so that
    * what asks for the space afterwards fails where it asks, and writes into no folder that
    * is gone.
    */
  def withoutFileSpace(reason: String): Unit = instance = Left(reason)
}
