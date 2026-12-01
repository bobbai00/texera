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

import org.apache.texera.dao.jooq.generated.enums.PrivilegeEnum

/**
  * How much a user may do with a resource. Each level allows what the levels before it allow:
  * READ opens and lists it, WRITE changes and shares it, OWN deletes it and decides whether it
  * is public.
  */
sealed abstract class AccessLevel(val rank: Int, val name: String) extends Ordered[AccessLevel] {
  override def compare(that: AccessLevel): Int = rank.compare(that.rank)
  override def toString: String = name

  /**
    * The level in the words of an access list, for an answer that has no word for owning: an
    * owner may write.
    */
  def privilege: PrivilegeEnum =
    if (this >= AccessLevel.Write) PrivilegeEnum.WRITE
    else if (this == AccessLevel.Read) PrivilegeEnum.READ
    else PrivilegeEnum.NONE
}

object AccessLevel {
  case object None extends AccessLevel(0, "NONE")
  case object Read extends AccessLevel(1, "READ")
  case object Write extends AccessLevel(2, "WRITE")
  case object Own extends AccessLevel(3, "OWN")

  val all: Seq[AccessLevel] = Seq(None, Read, Write, Own)

  def ofRank(rank: Int): AccessLevel = all.find(_.rank == rank).getOrElse(None)

  def named(name: String): Option[AccessLevel] = all.find(_.name.equalsIgnoreCase(name))

  /** The level a row of the access list gives. */
  def of(privilege: PrivilegeEnum): AccessLevel =
    privilege match {
      case PrivilegeEnum.WRITE => Write
      case PrivilegeEnum.READ  => Read
      case _                   => None
    }
}
