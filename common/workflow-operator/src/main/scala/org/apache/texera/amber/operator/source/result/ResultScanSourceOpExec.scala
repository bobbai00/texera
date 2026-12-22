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

package org.apache.texera.amber.operator.source.result

import org.apache.texera.amber.core.executor.SourceOperatorExecutor
import org.apache.texera.amber.core.storage.DocumentFactory
import org.apache.texera.amber.core.tuple.{Tuple, TupleLike}
import org.apache.texera.amber.util.JSONUtils.objectMapper

import java.net.URI

/**
  * Puts out the rows of the table a [[ResultScanSourceOpDesc]] names, in the order the table
  * holds them. The execution asks for the table as itself: the Dashboard service let it read
  * the table before its computing unit was handed the plan.
  */
class ResultScanSourceOpExec private[result] (descString: String) extends SourceOperatorExecutor {

  private val desc: ResultScanSourceOpDesc =
    objectMapper.readValue(descString, classOf[ResultScanSourceOpDesc])

  override def produceTuple(): Iterator[TupleLike] =
    DocumentFactory.openDocument(new URI(desc.uri))._1.get().asInstanceOf[Iterator[Tuple]]
}
