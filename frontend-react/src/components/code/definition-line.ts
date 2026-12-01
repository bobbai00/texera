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

/**
 * The line, counted from 1, where `name` is defined, as Python, JavaScript, Scala or Go write a definition, or else
 * the first line where it appears; none where it does not.
 */
export function definitionLine(code: string, name: string): number | undefined {
  const escaped = name.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
  const definition = new RegExp(
    `^\\s*(?:async\\s+def|def|class|function|const|let|var|val|object|fun|func)\\s+${escaped}\\b`
  );
  const mention = new RegExp(`\\b${escaped}\\b`);
  const lines = code.split("\n");
  const at = lines.findIndex(line => definition.test(line));
  const found = at >= 0 ? at : lines.findIndex(line => mention.test(line));
  return found >= 0 ? found + 1 : undefined;
}
