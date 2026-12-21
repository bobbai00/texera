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

import { useSyncExternalStore } from "react";
import { getSignedInUser, type Reader, readerOf, type SignedInUser, subscribe } from "@/lib/sign-in";

/** The current sign-in, or null; a component re-renders when it changes, in this tab or another. */
export function useSignedInUser(): SignedInUser | null {
  return useSyncExternalStore(subscribe, getSignedInUser);
}

/** Who reads the page: the signed-in user, or a guest; a component re-renders when the sign-in changes. */
export function useReader(): Reader {
  return readerOf(useSignedInUser());
}
