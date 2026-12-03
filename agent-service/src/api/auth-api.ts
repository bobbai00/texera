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

import { createHmac, timingSafeEqual } from "node:crypto";
import { env } from "../config/env";
import type { UserInfo } from "../types/agent";

export type { UserInfo } from "../types/agent";

// Whether the dashboard service issued this token: its signature is the HMAC-SHA256
// of the first two segments under the shared secret, as JwtAuth.scala writes it. The
// header's own `alg` is never consulted, so a token cannot choose a weaker check.
function isSignedByTexera(token: string): boolean {
  const parts = token.split(".");
  if (parts.length !== 3) {
    return false;
  }
  const expected = createHmac("sha256", env.AUTH_JWT_SECRET).update(`${parts[0]}.${parts[1]}`).digest();
  const actual = Buffer.from(parts[2], "base64url");
  return actual.length === expected.length && timingSafeEqual(actual, expected);
}

// The user a login token names, or undefined unless the dashboard service signed it, it has
// not expired, and it carries a whole-number user id. Anyone can write a token's claims; only
// the dashboard service can sign them, so the claims are read only after the signature holds.
export function verifyToken(token: string | undefined): UserInfo | undefined {
  if (!token || !isSignedByTexera(token)) {
    return undefined;
  }
  let claims: any;
  try {
    claims = JSON.parse(Buffer.from(token.split(".")[1], "base64url").toString("utf-8"));
  } catch {
    return undefined;
  }
  // `exp` is a UNIX second count. A token without one never expires.
  if (claims?.exp && Date.now() >= claims.exp * 1000) {
    return undefined;
  }
  if (!Number.isInteger(claims?.userId)) {
    return undefined;
  }
  return {
    uid: claims.userId,
    name: claims.sub,
    email: claims.email || "",
    role: claims.role || "REGULAR",
  };
}

// The helpers below read a token's claims without checking its signature. They are for a
// request whose every effect goes through a service that verifies the same token, as a chat's
// do through the catalog: what they read only names who the request says it is from.

function decodeJWT(token: string): any {
  try {
    const parts = token.split(".");
    if (parts.length !== 3) {
      throw new Error("Invalid JWT format");
    }
    return JSON.parse(Buffer.from(parts[1], "base64").toString("utf-8"));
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
    const payload = decodeJWT(token);
    if (!payload.exp) return false;
    return Date.now() >= payload.exp * 1000;
  } catch {
    return true;
  }
}

export function validateToken(token: string): boolean {
  return !isTokenExpired(token);
}

export function extractBearerToken(header: string | undefined): string | undefined {
  if (!header) return undefined;
  const [scheme, token] = header.split(" ");
  return scheme?.toLowerCase() === "bearer" && token ? token : undefined;
}

export function createAuthHeaders(token: string): Record<string, string> {
  return {
    Authorization: `Bearer ${token}`,
    "Content-Type": "application/json",
  };
}

/**
 * The headers of a request to a computing unit: the id of the user it is from, and no token. A
 * unit verifies none. Only the gateway, the Dashboard service and this service reach it, and it
 * takes their word for who a request is from.
 *
 * The user is the one `token` names. The token is not verified here: use this for a request
 * that follows one the Dashboard service accepted with the same token.
 */
export function createUnitHeaders(token: string): Record<string, string> {
  const { uid } = extractUserFromToken(token);
  if (!Number.isInteger(uid)) {
    throw new Error("The token names no user");
  }
  return {
    "x-user-id": String(uid),
    "Content-Type": "application/json",
  };
}
