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

// The routes the File Service has for datasets and for models alike, each under its kind's own path (DatasetResource
// and ModelResource, which hand them to ResourceUploadService.scala): one resource, deleting it, its versions, the
// files of a version and a link to each, uploading files, and making a version of them. They answer with the fields
// the app reads, in the server's shapes, and fail with the server's statuses and messages. Only the words differ: a
// dataset's id is its did and a version's its dvid, a model's its mid and mvid, and so on (`VersionedKind` below).

import { http, HttpResponse } from "msw/http";
import { errorResponse, type MockPrivilege, type MockResource, privilegeOf } from "./access";
import { signedInUser } from "./auth";
import type { MockDb } from "./index";

/** A version of a dataset or a model, with every file it has, not only the new ones, by path: "notes/README.md". */
export interface MockVersionFiles {
  name: string;
  creationTime: number;
  files: Record<string, Uint8Array<ArrayBuffer>>;
}

/** What a dataset and a model each keep of their files: their versions, and what waits for the next one. */
export interface MockVersionedRecord {
  name: string;
  /** In the order they were made. */
  versions: MockVersionFiles[];
  /** The files uploaded since the last version, by path: what the next version commits (LakeFS's branch main). */
  staged: Record<string, Uint8Array<ArrayBuffer>>;
  /** The multipart uploads in progress, by file path. */
  uploads: Record<string, MockUpload>;
}

export interface MockUpload {
  fileSize: number;
  partSize: number;
  /** The parts received so far, by part number. */
  parts: Record<number, Uint8Array<ArrayBuffer>>;
}

/** A file or folder of a version, as LakeFSFileNodeSerializer.java writes it. */
type FileNodeJson =
  | { type: "file"; name: string; parentDir: string; size: number }
  | { type: "directory"; name: string; parentDir: string; children: FileNodeJson[] };

/**
 * What the routes need to know of one kind: where its records are, and the words the server uses for it. `answer`
 * is the record as the server sends it to a user with a privilege on it; `version` a version as it sends it.
 */
export interface VersionedKind<R extends MockVersionedRecord, V extends MockVersionFiles> {
  kind: "dataset" | "model";
  /** What the server calls it in a message: "Dataset", "Model". */
  word: string;
  records: (db: MockDb) => R[];
  remove: (db: MockDb, record: R) => void;
  idOf: (record: R) => number;
  versionsOf: (record: R) => V[];
  versionIdOf: (version: V) => number;
  /** The id of the next version, unique across the kind, like the server's serial ids. */
  nextVersionId: (db: MockDb) => number;
  newVersion: (id: number, name: string, files: MockVersionFiles["files"]) => V;
  answer: (db: MockDb, record: R, uid: number, privilege: MockPrivilege | "NONE") => object;
  versionAnswer: (version: V) => object;
  /** The query parameter an upload names the resource by, and the key a new version comes in. */
  nameParam: string;
  versionKey: string;
}

/** Where the links of presign-download point: the storage server, which LakeFS signs them for. */
export const storageOf = (kind: "dataset" | "model") => `http://storage.test/texera-${kind}`;
const mebibyte = 1024 * 1024;

export function versionedHandlers<R extends MockVersionedRecord, V extends MockVersionFiles>(
  db: MockDb,
  of: VersionedKind<R, V>
) {
  const { kind, word } = of;
  const noAccess = `User has no access to this ${kind}`;
  const storage = storageOf(kind);

  function resourceOf(record: R): MockResource {
    return db.resources.find(resource => resource.type === kind && resource.id === of.idOf(record))!;
  }

  function emailOf(uid: number): string {
    return db.users.find(user => user.uid === uid)!.email;
  }

  /**
   * The resource and the signed-in user's privilege on it, when the user may view it, change it ("WRITE"), or delete
   * it ("OWNER"); otherwise the server's answer.
   */
  function authorize(request: Request, id: number, needs: "READ" | "WRITE" | "OWNER") {
    const user = signedInUser(db, request);
    if (user instanceof Response) return user;
    const record = of.records(db).find(candidate => of.idOf(candidate) === id);
    if (!record) return errorResponse(404, `${word} ${id} not found`);
    const resource = resourceOf(record);
    const privilege = privilegeOf(db, resource, user.uid);
    const allowed = {
      READ: resource.isPublic || privilege !== "NONE",
      WRITE: privilege === "WRITE",
      OWNER: resource.ownerUid === user.uid,
    }[needs];
    return allowed ? { user, record, privilege } : errorResponse(403, noAccess);
  }

  /** The resource named by its owner's email and its name, as the multipart calls name it, if the user may change it. */
  function uploadTarget(request: Request, url: URL) {
    const user = signedInUser(db, request);
    if (user instanceof Response) return user;
    const owner = db.users.find(candidate => candidate.email === url.searchParams.get("ownerEmail"));
    const record = of
      .records(db)
      .find(
        candidate =>
          candidate.name === url.searchParams.get(of.nameParam) && resourceOf(candidate).ownerUid === owner?.uid
      );
    if (!record) return errorResponse(400, `${word} not found`);
    return privilegeOf(db, resourceOf(record), user.uid) === "WRITE" ? record : errorResponse(403, noAccess);
  }

  return [
    // GET /{kind}/presign-download?filePath=/{kind}/<owner email>/<name>/<version>/<path> -> {presignedUrl}
    http.get(`/api/${kind}/presign-download`, ({ request }) => {
      const user = signedInUser(db, request);
      if (user instanceof Response) return user;
      const [, , ownerEmail, name, versionName, ...path] = filePathOf(new URL(request.url)).split("/");
      const owner = db.users.find(candidate => candidate.email === ownerEmail);
      const record = of
        .records(db)
        .find(candidate => candidate.name === name && resourceOf(candidate).ownerUid === owner?.uid);
      const version = record && of.versionsOf(record).find(candidate => candidate.name === versionName);
      const filePath = path.join("/");
      if (!record || !version?.files[filePath]) {
        return HttpResponse.json(
          { message: `Error while generating a presigned URL for file '${filePath}': LakeFS resource not found.` },
          { status: 404 }
        );
      }
      const resource = resourceOf(record);
      if (!resource.isPublic && privilegeOf(db, resource, user.uid) === "NONE") return errorResponse(403, noAccess);
      const link = `${storage}/${of.versionIdOf(version)}?path=${encodeURIComponent(filePath)}`;
      return HttpResponse.json({ presignedUrl: link });
    }),

    // A presigned link: the file itself, from the storage server. The link grants access, so it needs no token. The
    // server calls every file "binary/octet-stream", and sends part of one for a range, as S3 does.
    http.get<{ version: string }>(`${storage}/:version`, ({ request, params }) => {
      const version = of
        .records(db)
        .flatMap(of.versionsOf)
        .find(candidate => of.versionIdOf(candidate) === Number(params.version));
      const file = version?.files[new URL(request.url).searchParams.get("path") ?? ""];
      if (!file) return HttpResponse.xml("<Error><Code>NoSuchKey</Code></Error>", { status: 404 });
      const headers = { "Content-Type": "binary/octet-stream" };
      const range = /^bytes=(\d+)-(\d+)$/.exec(request.headers.get("Range") ?? "");
      if (!range) return new HttpResponse(file, { headers });
      const [start, end] = [Number(range[1]), Math.min(Number(range[2]), file.length - 1)];
      return new HttpResponse(file.slice(start, end + 1), {
        status: 206,
        headers: { ...headers, "Content-Range": `bytes ${start}-${end}/${file.length}` },
      });
    }),

    // POST /{kind}/multipart-upload?type=init|finish|abort&ownerEmail&<name>&filePath, with an empty JSON body.
    // init also takes fileSizeBytes, partSizeBytes and restart, and answers which parts to send.
    http.post(`/api/${kind}/multipart-upload`, ({ request }) => {
      const unsupported = unsupportedMediaType(request, "application/json");
      if (unsupported) return unsupported;
      const url = new URL(request.url);
      const type = url.searchParams.get("type");
      // The server also lists unfinished uploads (type=list), which this app does not use.
      if (type !== "init" && type !== "finish" && type !== "abort") {
        return errorResponse(400, "Invalid type parameter. Use 'list', 'init', 'finish', 'abort'.");
      }
      const record = uploadTarget(request, url);
      if (record instanceof Response) return record;
      const filePath = filePathOf(url);
      const upload = record.uploads[filePath];

      if (type === "init") {
        const fileSize = Number(url.searchParams.get("fileSizeBytes"));
        const partSize = Number(url.searchParams.get("partSizeBytes"));
        const maxFileSize = Number(db.settings[`${kind}_single_file_upload_max_size_mib`]) * mebibyte;
        if (!(fileSize > 0)) return errorResponse(400, "fileSizeBytes must be > 0");
        if (fileSize > maxFileSize) {
          return errorResponse(400, `fileSizeBytes=${fileSize} exceeds singleFileUploadMaxBytes=${maxFileSize}`);
        }
        if (!(partSize > 0)) return errorResponse(400, "partSizeBytes must be > 0");
        // An unfinished upload of the same size in the same parts is resumed, unless restart is true
        // (ResourceUploadService.scala); anything else starts over.
        const resumed =
          url.searchParams.get("restart") !== "true" && upload?.fileSize === fileSize && upload.partSize === partSize;
        const started = resumed ? upload : (record.uploads[filePath] = { fileSize, partSize, parts: {} });
        return HttpResponse.json({ missingParts: missingParts(started) });
      }

      if (!upload) return errorResponse(404, "Upload session not found or already finalized");
      if (type === "abort") {
        delete record.uploads[filePath];
        return HttpResponse.json({ message: "Multipart upload aborted successfully" });
      }
      const missing = missingParts(upload);
      if (missing.length > 0) {
        return errorResponse(409, `Upload incomplete. Some missing ETags for parts are: ${missing.join(", ")}`);
      }
      delete record.uploads[filePath];
      record.staged[filePath] = concat(partNumbers(upload).map(partNumber => upload.parts[partNumber]));
      return HttpResponse.json({ message: "Multipart upload completed successfully", filePath });
    }),

    // POST /{kind}/multipart-upload/part?ownerEmail&<name>&filePath&partNumber, with the part's bytes. Every part but
    // the last is partSizeBytes long. (The server also wants at least 5 MiB, which this skips.)
    http.post(`/api/${kind}/multipart-upload/part`, async ({ request }) => {
      const unsupported = unsupportedMediaType(request, "application/octet-stream");
      if (unsupported) return unsupported;
      const url = new URL(request.url);
      const record = uploadTarget(request, url);
      if (record instanceof Response) return record;
      const upload = record.uploads[filePathOf(url)];
      if (!upload) return errorResponse(404, "Upload session not found. Call type=init first.");
      const partNumber = Number(url.searchParams.get("partNumber"));
      if (!partNumbers(upload).includes(partNumber)) {
        return errorResponse(400, `${partNumber} exceeds the requested parts on init: ${partNumbers(upload).length}`);
      }
      const expected = Math.min(upload.partSize, upload.fileSize - (partNumber - 1) * upload.partSize);
      const bytes = new Uint8Array(await request.arrayBuffer());
      if (bytes.byteLength !== expected) {
        return errorResponse(
          400,
          `Invalid part size for partNumber=${partNumber}. Expected Content-Length=${expected}, got ${bytes.byteLength}.`
        );
      }
      upload.parts[partNumber] = bytes;
      return new HttpResponse();
    }),

    // GET /{kind}/{id}: the resource, and what the user may do with it ("NONE" for a public one not shared with them).
    http.get<{ id: string }>(`/api/${kind}/:id`, ({ request, params }) => {
      const found = authorize(request, Number(params.id), "READ");
      if (found instanceof Response) return found;
      return HttpResponse.json(of.answer(db, found.record, found.user.uid, found.privilege));
    }),

    // DELETE /{kind}/{id}: only its owner may delete it.
    http.delete<{ id: string }>(`/api/${kind}/:id`, ({ request, params }) => {
      const found = authorize(request, Number(params.id), "OWNER");
      if (found instanceof Response) return found;
      const resource = resourceOf(found.record);
      of.remove(db, found.record);
      db.resources = db.resources.filter(other => other !== resource);
      return new HttpResponse();
    }),

    // GET /{kind}/{id}/version/list: newest first, to whoever may read it, as its owner, as one it is shared with, or
    // because it is public.
    http.get<{ id: string }>(`/api/${kind}/:id/version/list`, ({ request, params }) => {
      const found = authorize(request, Number(params.id), "READ");
      if (found instanceof Response) return found;
      return HttpResponse.json(of.versionsOf(found.record).toReversed().map(of.versionAnswer));
    }),

    // GET /{kind}/{id}/publicVersion/list: the versions of a public one, to anyone, signed in or not. One that is not
    // there is no public one either.
    http.get<{ id: string }>(`/api/${kind}/:id/publicVersion/list`, ({ params }) => {
      const record = of.records(db).find(candidate => of.idOf(candidate) === Number(params.id));
      if (!record || !resourceOf(record).isPublic) return errorResponse(403, noAccess);
      return HttpResponse.json(of.versionsOf(record).toReversed().map(of.versionAnswer));
    }),

    // GET /{kind}/{id}/version/{versionId}/rootFileNodes -> {fileNodes}: the files and folders at the top of the
    // version.
    http.get<{ id: string; version: string }>(
      `/api/${kind}/:id/version/:version/rootFileNodes`,
      ({ request, params }) => {
        const found = authorize(request, Number(params.id), "READ");
        if (found instanceof Response) return found;
        const { record } = found;
        const version = of.versionsOf(record).find(candidate => of.versionIdOf(candidate) === Number(params.version));
        if (!version) return errorResponse(404, `${word} Version not found`);
        const versionPath = `/${kind}/${emailOf(resourceOf(record).ownerUid)}/${record.name}/${version.name}`;
        return HttpResponse.json({ fileNodes: fileNodes(versionPath, version.files) });
      }
    ),

    // POST /{kind}/{id}/version/create, with the description as text: commits every staged file. The server also
    // answers with the version's files; the app reads only the version.
    http.post<{ id: string }>(`/api/${kind}/:id/version/create`, async ({ request, params }) => {
      const unsupported = unsupportedMediaType(request, "text/plain");
      if (unsupported) return unsupported;
      const found = authorize(request, Number(params.id), "WRITE");
      if (found instanceof Response) return found;
      const { record } = found;
      const description = await request.text();
      if (description.includes("/")) {
        return errorResponse(
          400,
          "Invalid version description: '/' is not allowed because the version name is part of the paths of its files."
        );
      }
      if (Object.keys(record.staged).length === 0) {
        return errorResponse(400, `No changes detected in ${kind}. Version creation aborted.`);
      }
      const versions = of.versionsOf(record);
      const number = versions.length + 1;
      const version = of.newVersion(of.nextVersionId(db), description ? `v${number} - ${description}` : `v${number}`, {
        ...versions.at(-1)?.files,
        ...record.staged,
      });
      versions.push(version);
      record.staged = {};
      return HttpResponse.json({ [of.versionKey]: of.versionAnswer(version) });
    }),
  ];
}

/** The numbers of an upload's parts, from 1. */
function partNumbers({ fileSize, partSize }: MockUpload): number[] {
  return Array.from({ length: Math.ceil(fileSize / partSize) }, (_, index) => index + 1);
}

function missingParts(upload: MockUpload): number[] {
  return partNumbers(upload).filter(partNumber => !upload.parts[partNumber]);
}

/**
 * The filePath of a multipart or download call. The server decodes it twice: as a query parameter, then again
 * with Java's URLDecoder, which also reads "+" as a space and fails on a "%" that starts no escape.
 */
function filePathOf(url: URL): string {
  return decodeURIComponent((url.searchParams.get("filePath") ?? "").replaceAll("+", " "));
}

/** Each endpoint takes one content type (JAX-RS @Consumes), and answers any other with 415. */
export function unsupportedMediaType(request: Request, type: string): Response | undefined {
  if (!request.headers.get("Content-Type")?.startsWith(type)) {
    return errorResponse(415, "HTTP 415 Unsupported Media Type");
  }
}

/** The files and folders at one level of a version, as LakeFSFileNode.scala lists them: in reverse order of name. */
function fileNodes(parentDir: string, files: Record<string, Uint8Array>): FileNodeJson[] {
  const nodes: FileNodeJson[] = [];
  const folders: Record<string, Record<string, Uint8Array>> = {};
  for (const [path, bytes] of Object.entries(files)) {
    const [name, ...rest] = path.split("/");
    if (rest.length === 0) nodes.push({ type: "file", name, parentDir, size: bytes.byteLength });
    else (folders[name] ??= {})[rest.join("/")] = bytes;
  }
  for (const [name, inside] of Object.entries(folders)) {
    nodes.push({ type: "directory", name, parentDir, children: fileNodes(`${parentDir}/${name}`, inside) });
  }
  return nodes.sort((a, b) => (a.name < b.name ? 1 : -1));
}

/** Text as the bytes of a file. */
export function bytesOf(text: string): Uint8Array<ArrayBuffer> {
  return new TextEncoder().encode(text);
}

function concat(parts: Uint8Array[]): Uint8Array<ArrayBuffer> {
  const bytes = new Uint8Array(parts.reduce((size, part) => size + part.byteLength, 0));
  let offset = 0;
  for (const part of parts) {
    bytes.set(part, offset);
    offset += part.byteLength;
  }
  return bytes;
}
