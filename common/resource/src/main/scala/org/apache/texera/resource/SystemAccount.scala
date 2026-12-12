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
package org.apache.texera.resource

/**
  * The system account: uid 0, outside the sequence that numbers everyone else, made by
  * sql/texera_ddl.sql. It owns what comes with Texera, such as the built-in environments, has no
  * email and no way to sign in, and administrators act for it: what it owns, they may change.
  */
object SystemAccount {
  final val Uid: Integer = Integer.valueOf(0)

  def owns(ownerUid: Integer): Boolean = ownerUid != null && ownerUid.intValue == Uid.intValue

  /**
    * Why what the system account owns is not shared and not put in a project: it is public, so
    * everyone reads it, and only administrators change it. Nor is anything shared with it.
    */
  final val NotShared =
    "What comes with Texera is shared with no one and is in no project: everyone may read it, " +
      "and only administrators change it."
}
