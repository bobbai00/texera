/**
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

// How a version on a workflow is said in words, as the catalog names it.

import { useQuery } from "@tanstack/react-query";
import { versionNodeQuery } from "@/components/resource/version-node";
import type { Reader } from "@/lib/sign-in";

/**
 * A version on a workflow in words, as a sentence names it: by the name of its dataset or model and its own, as the
 * catalog names them to `reader`, such as "penguins v1"; by its numbers until the catalog answers, or where it does
 * not, as for a version the reader may not read, as its capsule is titled then.
 */
export function useVersionWords(version: { rid: number; vno: number }, reader: Reader): string {
  const { data: named } = useQuery(versionNodeQuery(version, reader));
  return named ? `${named.name} ${named.version}` : `Version ${version.vno} of resource ${version.rid}`;
}
