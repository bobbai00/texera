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

import { useStoredState } from "@/components/use-stored-state";
import { defaultResourceView, isResourceView, type ResourceView } from "./resource-views";

/**
 * The view the user likes their lists in, with the way to change it: for the switch above a list, and the list under
 * it. Their browser keeps it for the next list they open, so one choice serves every list; a browser that keeps
 * nothing shows the first view.
 */
export function useResourceView() {
  return useStoredState<ResourceView>("texera.resourceView", stored =>
    isResourceView(stored) ? stored : defaultResourceView
  );
}
