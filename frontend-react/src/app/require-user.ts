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

import { redirect } from "@tanstack/react-router";
import { getSignedInUser, isActive } from "@/lib/sign-in";

/**
 * Sends a guest away from what only a user has: someone who is not signed in to sign in, and back to the address
 * they asked for afterwards, and someone whose account may not use Texera to the page that says so.
 */
export function requireUser(location: { href: string }): void {
  const signedIn = getSignedInUser();
  if (!signedIn) throw redirect({ to: "/sign-in", search: { redirect: location.href } });
  if (!isActive(signedIn)) throw redirect({ to: "/inactive" });
}
