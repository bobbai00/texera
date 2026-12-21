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
package org.apache.texera.amber.core.storage

/**
  * Finds the path operators name a version of a dataset or a model by
  * (`/<kind>/<owner's email>/<name>/<version's name>`), from the ids a workflow names it by:
  * the resource's id and the version's number, which a rename leaves as they are.
  */
trait VersionPathResolver {

  /**
    * The path of version `vno` of the dataset or model `rid`: none where there is no such
    * version, or where whoever the resolver is for may not read it.
    */
  def resolve(rid: Int, vno: Int): Option[String]
}
