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

// Who a login token is for, read from its claims without checking its signature. That is enough here: every effect a
// request has goes through a service that verifies the same token, as a chat's do through the catalog, so what is read
// only names who the request says it is from.

import type { UserInfo } from "../types/agent";

/** What a login token says of its user, as JwtAuth.scala writes it. */
interface Claims {
  userId: number;
  sub: string;
  email?: string;
  role?: string;
  /** When it expires, in seconds of UNIX time. A token without one never does. */
  exp?: number;
}

function decodeJWT(token: string): Claims {
  try {
    const parts = token.split(".");
    if (parts.length !== 3) {
      throw new Error("Invalid JWT format");
    }
    return JSON.parse(Buffer.from(parts[1], "base64url").toString("utf-8")) as Claims;
  } catch (error) {
    throw new Error(`Failed to decode JWT: ${error}`);
  }
}

export function extractUserFromToken(token: string): UserInfo {
  const payload = decodeJWT(token);
  return {
    uid: payload.userId,
    name: payload.sub,
    email: payload.email || "",
    role: payload.role || "REGULAR",
  };
}

function isTokenExpired(token: string): boolean {
  try {
    const { exp } = decodeJWT(token);
    return exp !== undefined && exp !== 0 && Date.now() >= exp * 1000;
  } catch {
    return true;
  }
}

export function validateToken(token: string): boolean {
  return !isTokenExpired(token);
}

export function createAuthHeaders(token: string): Record<string, string> {
  return {
    Authorization: `Bearer ${token}`,
    "Content-Type": "application/json",
  };
}
