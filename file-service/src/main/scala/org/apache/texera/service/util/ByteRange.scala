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

/** What a `Range` header asks of a file. */
sealed trait ByteRange

object ByteRange {

  /** All of the file: no header, or one this service does not answer in parts. */
  case object Whole extends ByteRange

  /** The bytes from `first` to `last`, both counted from 0 and both in the file. */
  final case class Part(first: Long, last: Long) extends ByteRange {
    def length: Long = last - first + 1
  }

  /** A range that is well written, and of which the file has no byte. */
  case object NotSatisfiable extends ByteRange

  private val Bytes = "bytes="

  // A position in a file, short enough to be read as a Long.
  private val Position = "[0-9]{1,18}"

  /**
    * What `header` asks of a file of `size` bytes (RFC 9110, section 14): one range of bytes,
    * as `bytes=0-99`, `bytes=100-` or `bytes=-100`. A header that is not one such range is
    * ignored, as the RFC lets a server do, and the whole file is the answer: several ranges
    * at once would be a multipart body, which nothing here asks for.
    */
  def of(header: String, size: Long): ByteRange =
    Option(header)
      .map(_.trim)
      .filter(_.startsWith(Bytes))
      .map(_.substring(Bytes.length).trim) match {
      case None => Whole
      case Some(range) =>
        range.split("-", -1) match {
          // The last `count` bytes.
          case Array("", count) if count.matches(Position) =>
            val wanted = count.toLong
            if (wanted == 0 || size == 0) NotSatisfiable
            else Part(math.max(0L, size - wanted), size - 1)
          // From `first` to the end.
          case Array(first, "") if first.matches(Position) =>
            if (first.toLong >= size) NotSatisfiable else Part(first.toLong, size - 1)
          case Array(first, last) if first.matches(Position) && last.matches(Position) =>
            if (last.toLong < first.toLong) Whole
            else if (first.toLong >= size) NotSatisfiable
            else Part(first.toLong, math.min(last.toLong, size - 1))
          case _ => Whole
        }
    }
}
