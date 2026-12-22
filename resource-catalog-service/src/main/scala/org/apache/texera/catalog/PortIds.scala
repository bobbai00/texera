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
package org.apache.texera.catalog

/** The ports of operators as `operator_port_executions` names them (GlobalPortIdentitySerde). */
object PortIds {

  private val PortId =
    """\(logicalOpId=([^,]+),layerName=([^,]+),portId=([^,]+),isInternal=([^,]+),isInput=([^)]+)\)""".r

  /** The operator and the output port a port's id names; None for an input or internal port. */
  def outputOf(globalPortId: String): Option[(String, Int)] =
    globalPortId match {
      case PortId(operatorId, _, port, "false", "false") => port.toIntOption.map(operatorId -> _)
      case _                                             => None
    }
}
