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

import { TestBed } from "@angular/core/testing";
import { HttpErrorResponse } from "@angular/common/http";
import { AppSettings } from "../../../common/app-setting";
import { HttpClientTestingModule, HttpTestingController } from "@angular/common/http/testing";
import { PythonEnvironment, PythonEnvironmentService } from "./python-environment.service";
import { commonTestProviders } from "../../../common/testing/test-utils";

describe("PythonEnvironmentService", () => {
  const endpoint = `${AppSettings.getApiEndpoint()}/v1/environments`;
  let service: PythonEnvironmentService;
  let httpTestingController: HttpTestingController;

  /** An environment as the catalog answers with it: the user's own, at its newest version, unless `more` says otherwise. */
  const catalogEnvironment = (rid: number, name: string, requirements: string[], more: object = {}) => ({
    rid,
    kind: "environment",
    name,
    creationTime: "2026-12-01T00:00:00Z",
    owner: { uid: 1, name: "texera" },
    isPublic: false,
    accessLevel: "OWN",
    latest: { rid, vno: 1, creationTime: "2026-12-01T00:00:00Z", python: "3.12", requirements, gpu: false, builds: [] },
    ...more,
  });

  beforeEach(() => {
    TestBed.configureTestingModule({
      imports: [HttpClientTestingModule],
      providers: [PythonEnvironmentService, ...commonTestProviders],
    });
    service = TestBed.inject(PythonEnvironmentService);
    httpTestingController = TestBed.inject(HttpTestingController);
  });

  afterEach(() => httpTestingController.verify());

  it("should be created", () => {
    expect(service).toBeTruthy();
  });

  it("list() reads every page of the catalog's list: the user's own, those shared with them and those that come with Texera", () => {
    let received: PythonEnvironment[] | undefined;
    service.list().subscribe(resp => (received = resp));

    httpTestingController.expectOne({ method: "GET", url: `${endpoint}?limit=200` }).flush({
      items: [
        // As an administrator sees it: theirs to change, but the system account's.
        catalogEnvironment(1, "Default", ["numpy==2.1.3", "pandas==2.2.3"], {
          owner: { uid: 0, name: "Texera" },
          isPublic: true,
          builtinKey: "default",
        }),
        catalogEnvironment(5, "nlp", ["nltk==3.9.1", "regex>=2024.11.6"]),
      ],
      nextCursor: "next",
    });
    httpTestingController
      .expectOne({ method: "GET", url: `${endpoint}?limit=200&cursor=next` })
      .flush({
        items: [catalogEnvironment(9, "vision", [], { owner: { uid: 2, name: "lin" }, accessLevel: "WRITE" })],
      });

    expect(received).toEqual([
      { rid: 1, name: "Default", packages: { numpy: "==2.1.3", pandas: "==2.2.3" }, own: false },
      { rid: 5, name: "nlp", packages: { nltk: "==3.9.1", regex: ">=2024.11.6" }, own: true },
      { rid: 9, name: "vision", packages: {}, own: false },
    ]);
  });

  it("create() POSTs the name and a requirement line for each package, and answers with the environment made", () => {
    let received: PythonEnvironment | undefined;
    service.create("env-a", { numpy: "==1.26.0", tqdm: "" }).subscribe(resp => (received = resp));

    const req = httpTestingController.expectOne({ method: "POST", url: endpoint });
    expect(req.request.body).toEqual({ name: "env-a", requirements: ["numpy==1.26.0", "tqdm"] });
    req.flush(catalogEnvironment(42, "env-a", ["numpy==1.26.0", "tqdm"]));

    expect(received).toEqual({ rid: 42, name: "env-a", packages: { numpy: "==1.26.0", tqdm: "" }, own: true });
  });

  it("update() adds a version with the packages when they changed, then renames, and answers with both", () => {
    let received: PythonEnvironment | undefined;
    service.update(7, "env-b", { pandas: ">=2.2", numpy: "" }).subscribe(resp => (received = resp));

    httpTestingController
      .expectOne({ method: "GET", url: `${endpoint}/7` })
      .flush(catalogEnvironment(7, "env-a", ["numpy"]));
    const version = httpTestingController.expectOne({ method: "POST", url: `${endpoint}/7/versions` });
    expect(version.request.body).toEqual({ requirements: ["pandas>=2.2", "numpy"] });
    version.flush({ rid: 7, vno: 2, python: "3.12", requirements: ["numpy", "pandas>=2.2"], gpu: false, builds: [] });
    const rename = httpTestingController.expectOne({ method: "PATCH", url: `${endpoint}/7` });
    expect(rename.request.body).toEqual({ name: "env-b" });
    rename.flush(catalogEnvironment(7, "env-b", ["numpy", "pandas>=2.2"]));

    expect(received).toEqual({ rid: 7, name: "env-b", packages: { numpy: "", pandas: ">=2.2" }, own: true });
  });

  it("update() asks for nothing more when the newest version adds the packages already, however they are written", () => {
    let received: PythonEnvironment | undefined;
    service.update(7, "env-a", { Scikit_Learn: "==1.6.1", numpy: "" }).subscribe(resp => (received = resp));

    httpTestingController
      .expectOne({ method: "GET", url: `${endpoint}/7` })
      .flush(catalogEnvironment(7, "env-a", ["numpy", "scikit-learn==1.6.1"]));

    expect(received).toEqual({ rid: 7, name: "env-a", packages: { numpy: "", "scikit-learn": "==1.6.1" }, own: true });
  });

  it("update() only renames when the packages are the same", () => {
    let received: PythonEnvironment | undefined;
    service.update(7, "env-b", { numpy: "" }).subscribe(resp => (received = resp));

    httpTestingController
      .expectOne({ method: "GET", url: `${endpoint}/7` })
      .flush(catalogEnvironment(7, "env-a", ["numpy"]));
    const rename = httpTestingController.expectOne({ method: "PATCH", url: `${endpoint}/7` });
    expect(rename.request.body).toEqual({ name: "env-b" });
    rename.flush(catalogEnvironment(7, "env-b", ["numpy"]));

    expect(received?.name).toBe("env-b");
  });

  it("update() keeps the name when the catalog refuses the packages", () => {
    const message = "Package \"pkg[extra]\" is not valid: it contains '['.";
    let failure: unknown;
    service.update(7, "env-b", { "pkg[extra]": "" }).subscribe({ error: (err: unknown) => (failure = err) });

    httpTestingController
      .expectOne({ method: "GET", url: `${endpoint}/7` })
      .flush(catalogEnvironment(7, "env-a", ["numpy"]));
    httpTestingController
      .expectOne({ method: "POST", url: `${endpoint}/7/versions` })
      .flush({ code: 400, message }, { status: 400, statusText: "Bad Request" });

    expect(failure).toBeInstanceOf(HttpErrorResponse);
    expect((failure as HttpErrorResponse).error.message).toBe(message);
  });

  it("delete() DELETEs /v1/environments/{rid}", () => {
    let completed = false;
    service.delete(9).subscribe({ complete: () => (completed = true) });

    const req = httpTestingController.expectOne({ method: "DELETE", url: `${endpoint}/9` });
    req.flush(null, { status: 204, statusText: "No Content" });
    expect(completed).toBe(true);
  });
});
