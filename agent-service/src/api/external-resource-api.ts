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

// The external resources of the Resource Catalog Service, as the agent reads one: something kept outside Texera,
// such as a repository on GitHub, that Texera refers to at one revision. The catalog is asked through the gateway
// with the generated client of the Texera API (v1/gen), with the token of the person the agent works for, as the chat
// store asks it.

import { getExternalResource, type ExternalResource } from "./v1/gen";
import { env } from "../config/env";

/** What the catalog said of a request it refused, where it said something. */
function wordsOf(error: unknown): string | undefined {
  if (typeof error === "object" && error !== null) {
    const { message } = error as { message?: unknown };
    if (typeof message === "string" && message.trim()) return message.trim();
  }
  return typeof error === "string" && error.trim() ? error.trim() : undefined;
}

/**
 * The external resource `rid`, as the person whose token it is may read it.
 *
 * @throws Error when there is none they may read, as for a rid of another kind, or when the catalog cannot be asked:
 *         in the catalog's words, where it gave some
 */
export async function readExternalResource(token: string | undefined, rid: number): Promise<ExternalResource> {
  const { data, error, response } = await getExternalResource({
    baseUrl: `${env.TEXERA_GATEWAY_ENDPOINT}/api`,
    auth: token,
    path: { rid },
  });
  if (data?.kind === "external-resource") return data;
  if (!response) {
    throw new Error(`The catalog could not be reached: ${error instanceof Error ? error.message : String(error)}`);
  }
  if (data) throw new Error(`No external resource ${rid}.`);
  throw new Error(wordsOf(error) ?? `The catalog answered ${response.status}.`);
}
