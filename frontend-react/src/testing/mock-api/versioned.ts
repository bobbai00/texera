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
  /** The files uploaded since the last version, by path: what the next version takes (the server's staging). */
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

/** A file or folder of a version, as FileNodeSerializer.java writes it. */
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
  /** A version as the server sends it, with its number among the resource's versions, counted from 1. */
  versionAnswer: (version: V, vno: number) => object;
  /** The query parameter an upload names the resource by, and the key a new version comes in. */
  nameParam: string;
  versionKey: string;
}

/**
 * A link to a file of a version, as presign-download answers one: to the File Service itself, by a path, with a token
 * that says which file. The server signs its token; this one only names the version and the file.
 */
const linkTo = (kind: "dataset" | "model", versionId: number, filePath: string) =>
  `/api/${kind}/download?token=${encodeURIComponent(`${versionId}.${filePath}`)}`;

/**
 * What the server says a file is, by its extension: what a browser shows from a link as what it is, and everything
 * else as bytes to save (ResourceUploadService.scala).
 */
const shownAs: Record<string, string> = {
  jpg: "image/jpeg",
  jpeg: "image/jpeg",
  png: "image/png",
  gif: "image/gif",
  webp: "image/webp",
  bmp: "image/bmp",
  avif: "image/avif",
  mp4: "video/mp4",
  webm: "video/webm",
  mov: "video/quicktime",
  mp3: "audio/mpeg",
  wav: "audio/wav",
  ogg: "audio/ogg",
  m4a: "audio/mp4",
  flac: "audio/flac",
};
const mebibyte = 1024 * 1024;

export function versionedHandlers<R extends MockVersionedRecord, V extends MockVersionFiles>(
  db: MockDb,
  of: VersionedKind<R, V>
) {
  const { kind, word } = of;
  const noAccess = `User has no access to this ${kind}`;

  /** The versions of a record as the server lists them: newest first, each with its number. */
  function answersOf(record: R): object[] {
    return of
      .versionsOf(record)
      .map((version, index) => of.versionAnswer(version, index + 1))
      .toReversed();
  }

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
      const logicalPath = filePathOf(new URL(request.url));
      const notFound = () => errorResponse(404, `File '${logicalPath}' not found`);
      const [, , ownerEmail, name, versionName, ...path] = logicalPath.split("/");
      const owner = db.users.find(candidate => candidate.email === ownerEmail);
      const record = of
        .records(db)
        .find(candidate => candidate.name === name && resourceOf(candidate).ownerUid === owner?.uid);
      const version = record && of.versionsOf(record).find(candidate => candidate.name === versionName);
      if (!record || !version) return notFound();
      // Whether the user may read is asked before whether the version has the file.
      const resource = resourceOf(record);
      if (!resource.isPublic && privilegeOf(db, resource, user.uid) === "NONE") return errorResponse(403, noAccess);
      const filePath = path.join("/");
      if (!version.files[filePath]) return notFound();
      return HttpResponse.json({ presignedUrl: linkTo(kind, of.versionIdOf(version), filePath) });
    }),

    // GET /{kind}/download?token=… -> the file itself, or the part of it a Range header asks for. The link's token
    // is what lets the caller read, so the route asks for no other. The server says what a browser shows from a link
    // is what it is, and that everything else is bytes to save.
    http.get(`/api/${kind}/download`, ({ request }) => {
      const [, versionId, filePath] = /^(\d+)\.(.+)$/s.exec(new URL(request.url).searchParams.get("token") ?? "") ?? [];
      if (versionId === undefined) return errorResponse(403, "The download link is not valid, or has run out.");
      const version = of
        .records(db)
        .flatMap(of.versionsOf)
        .find(candidate => of.versionIdOf(candidate) === Number(versionId));
      const file = version?.files[filePath];
      if (!file) return errorResponse(404, "The file is no longer there.");
      const name = filePath.split("/").at(-1)!;
      const extension = name.includes(".") ? name.split(".").at(-1)!.toLowerCase() : "";
      const headers = {
        "Content-Type": shownAs[extension] ?? "application/octet-stream",
        "Content-Disposition": `attachment; filename="${name.replace(/[^\x20-\x7e]|["\\]/g, "_")}"; filename*=UTF-8''${encodeURIComponent(name)}`,
        "Accept-Ranges": "bytes",
        "X-Content-Type-Options": "nosniff",
        "Content-Security-Policy": "default-src 'none'; sandbox",
      };
      const range = /^bytes=(\d+)-(\d+)$/.exec(request.headers.get("Range") ?? "");
      if (!range || Number(range[2]) < Number(range[1])) return new HttpResponse(file, { headers });
      if (Number(range[1]) >= file.length) {
        return HttpResponse.text(`The file has ${file.length} bytes, and none of those the request asked for.`, {
          status: 416,
          headers: { "Accept-Ranges": "bytes", "Content-Range": `bytes */${file.length}` },
        });
      }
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

    // GET /{kind}/public/{id}: a public one, to anyone, signed in or not, as no one it is shared with sees it
    // (DatasetResource.getPublicDataset, ModelResource.getPublicModel). One that is not there is not found; one that is
    // not public is no one's to see this way.
    http.get<{ id: string }>(`/api/${kind}/public/:id`, ({ params }) => {
      const record = of.records(db).find(candidate => of.idOf(candidate) === Number(params.id));
      if (!record) return errorResponse(404, `${word} not found`);
      if (!resourceOf(record).isPublic) return errorResponse(403, noAccess);
      return HttpResponse.json(of.answer(db, record, 0, "NONE"));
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
      return HttpResponse.json(answersOf(found.record));
    }),

    // GET /{kind}/{id}/publicVersion/list: the versions of a public one, to anyone, signed in or not. One that is not
    // there is no public one either.
    http.get<{ id: string }>(`/api/${kind}/:id/publicVersion/list`, ({ params }) => {
      const record = of.records(db).find(candidate => of.idOf(candidate) === Number(params.id));
      if (!record || !resourceOf(record).isPublic) return errorResponse(403, noAccess);
      return HttpResponse.json(answersOf(record));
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
      return HttpResponse.json({ [of.versionKey]: of.versionAnswer(version, number) });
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

/** The files and folders at one level of a version, as FileNode.scala lists them: in reverse order of name. */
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
