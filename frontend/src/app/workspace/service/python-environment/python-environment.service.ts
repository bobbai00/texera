/*
 * Licensed to the Apache Software Foundation (ASF) under one
 * or more contributor license agreements.  See the NOTICE file
 * distributed with this work for additional information
 * regarding copyright ownership.  The ASF licenses this file
 * to you under the Apache License, Version 2.0 (the
 * "License"); you may not use this file except in compliance
 * with the License.  You may obtain a copy of the License at
 *
 *     http://www.apache.org/licenses/LICENSE-2.0
 *
 * Unless required by applicable law or agreed to in writing, software
 * distributed under the License is distributed on an "AS IS" BASIS,
 * WITHOUT WARRANTIES OR CONDITIONS OF ANY KIND, either express or implied.
 * See the License for the specific language governing permissions and
 * limitations under the License.
 */

import { Injectable } from "@angular/core";
import { HttpClient } from "@angular/common/http";
import { EMPTY, Observable, of } from "rxjs";
import { expand, map, reduce, switchMap } from "rxjs/operators";
import { AppSettings } from "../../../common/app-setting";

/**
 * An environment of the catalog as the Environments page and a Python UDF's properties use it:
 * its name, and the packages its newest version adds, each with its bound ("==1.26.0", ">=2.2")
 * or "" for any version.
 */
export interface PythonEnvironment {
  /** Its id in the catalog. */
  rid: number;
  name: string;
  packages: Record<string, string>;
  /** Whether it is the user's own, neither shared with them nor one that comes with Texera. */
  own: boolean;
}

/** What this service reads of the catalog's environment (api/catalog/kinds/environment.tsp). */
interface CatalogEnvironment {
  rid: number;
  name: string;
  owner: { uid: number };
  accessLevel: "NONE" | "READ" | "WRITE" | "OWN";
  latest: CatalogEnvironmentVersion;
}

/** What this service reads of a version of an environment: the lines of the packages it adds. */
interface CatalogEnvironmentVersion {
  requirements: string[];
}

/** A page of a list of the catalog. */
interface CatalogPage<T> {
  items: T[];
  nextCursor?: string;
}

/** The account that owns the environments that come with Texera (SystemAccount in common/resource). */
const SYSTEM_UID = 0;

/** How many environments a page of the catalog's list holds at most. */
const PAGE_SIZE = 200;

/**
 * The user's Python environments, which the catalog keeps at /v1/environments: versioned, each
 * version adding packages to the one it is based on, down to Default, which brings Python.
 */
@Injectable({ providedIn: "root" })
export class PythonEnvironmentService {
  private readonly endpoint = `${AppSettings.getApiEndpoint()}/v1/environments`;

  constructor(private http: HttpClient) {}

  /** Every environment the user may use: their own, those shared with them and those that come with Texera. */
  list(): Observable<PythonEnvironment[]> {
    const page = (cursor?: string) =>
      this.http.get<CatalogPage<CatalogEnvironment>>(this.endpoint, {
        params: { limit: PAGE_SIZE, ...(cursor !== undefined && { cursor }) },
      });
    return page().pipe(
      expand(answer => (answer.nextCursor ? page(answer.nextCursor) : EMPTY)),
      reduce((all, answer) => all.concat(answer.items.map(fromCatalog)), [] as PythonEnvironment[])
    );
  }

  /** Makes an environment of the user's that adds `packages` to Default's newest version. */
  create(name: string, packages: Record<string, string>): Observable<PythonEnvironment> {
    return this.http
      .post<CatalogEnvironment>(this.endpoint, { name, requirements: requirementLines(packages) })
      .pipe(map(fromCatalog));
  }

  /**
   * Gives an environment `packages`, in a new version unless its newest version adds them
   * already, and then `name`. A new version is based on the newest version of the environment
   * the newest version is based on.
   */
  update(rid: number, name: string, packages: Record<string, string>): Observable<PythonEnvironment> {
    const url = `${this.endpoint}/${rid}`;
    const requirements = requirementLines(packages);
    return this.http.get<CatalogEnvironment>(url).pipe(
      switchMap(current =>
        sameLines(requirements, current.latest.requirements)
          ? of(current)
          : this.http
              .post<CatalogEnvironmentVersion>(`${url}/versions`, { requirements })
              .pipe(map(latest => ({ ...current, latest })))
      ),
      switchMap(current => (current.name === name ? of(current) : this.http.patch<CatalogEnvironment>(url, { name }))),
      map(fromCatalog)
    );
  }

  /** Deletes an environment of the user's, with its versions and their builds. */
  delete(rid: number): Observable<void> {
    return this.http.delete<void>(`${this.endpoint}/${rid}`);
  }
}

function fromCatalog(environment: CatalogEnvironment): PythonEnvironment {
  return {
    rid: environment.rid,
    name: environment.name,
    packages: Object.fromEntries(environment.latest.requirements.map(split)),
    own: environment.accessLevel === "OWN" && environment.owner.uid !== SYSTEM_UID,
  };
}

/** One requirement line for each package: its name, then its bound. */
function requirementLines(packages: Record<string, string>): string[] {
  return Object.entries(packages).map(([name, bound]) => name + bound);
}

/** A line's package name and its version bound, which starts at the first comparison sign. */
function split(line: string): [string, string] {
  const at = line.search(/[=<>~!]/);
  return at < 0 ? [line, ""] : [line.slice(0, at), line.slice(at)];
}

/**
 * Whether `lines` are `canonical`, the lines of a version, once written as the catalog writes
 * them (PythonRequirements.canonicalLines): each trimmed, its package's name in PEP 503 form,
 * without empty lines or repeats, sorted.
 */
function sameLines(lines: string[], canonical: string[]): boolean {
  const written = lines
    .map(line => line.trim())
    .filter(line => line !== "")
    .map(line => {
      const [name, bound] = split(line);
      return name.replace(/[-_.]+/g, "-").toLowerCase() + bound;
    });
  return [...new Set(written)].sort().join("\n") === canonical.join("\n");
}
