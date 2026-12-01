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

// What an operator was made from, which the canvas draws as chips above its card: the files of external resources,
// and the functions in them, that the agent made the operator's code of (`derivedFrom` in model.ts). A workflow's
// content can come from anywhere, a hand-made file or another app, so what is read of it is only what is whole.

import type { Derivation, Operator } from "./model";

/** What an operator was made from, each once, in the order it says them: of what it says, only what is whole. */
export function derivationsOf(operator: Operator): Derivation[] {
  const said: unknown = operator.derivedFrom;
  if (!Array.isArray(said)) return [];
  const seen = new Set<string>();
  return said.flatMap((entry: unknown): Derivation[] => {
    const read = derivationOf(entry);
    const key = read && JSON.stringify([read.rid, read.revision, read.path, read.symbol]);
    if (!read || !key || seen.has(key)) return [];
    seen.add(key);
    return [read];
  });
}

/** One thing an operator was made from, if it is whole: the resource's id and name, the revision, the file. */
function derivationOf(entry: unknown): Derivation | undefined {
  if (typeof entry !== "object" || entry === null) return undefined;
  const { rid, name, revision, path, symbol } = entry as Record<string, unknown>;
  const text = (value: unknown): value is string => typeof value === "string" && value.trim() !== "";
  if (!Number.isInteger(rid) || !text(name) || !text(revision) || !text(path)) return undefined;
  return { rid: rid as number, name, revision, path, ...(text(symbol) && { symbol }) };
}
