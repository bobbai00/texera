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

import type { SearchableKind } from "./api";
import { ResourceListPage } from "./resource-list-page";

/**
 * The page of a kind as a guest has it: what people made public, to find and open. Whoever signs in has the same
 * page with what else they may open, and the buttons that make and change things, from the kind's own feature.
 */
export function PublicResourceListPage({ kind }: { kind: SearchableKind }) {
  return (
    <ResourceListPage
      kind={kind}
      reader="guest"
      description="What people made public for everyone to find and open."
      emptyDescription="What anyone makes public, in its sharing, is listed here."
    />
  );
}
