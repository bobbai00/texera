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

import { describe, expect, it } from "vitest";
import {
  externalResource,
  note,
  operation,
  read,
  readCode,
  readFile,
  readResultVersion,
  resultVersion,
  version,
  workflowContent,
} from "@/testing/workflow";
import { freshPiece, pieceOf, pieceText, readPiece } from "./clipboard";
import {
  emptyContent,
  emptyPiece,
  placesOf,
  type Point,
  resultIdOf,
  type WorkflowContent,
  type WorkflowPiece,
} from "./model";

const ada = { content: "Check the units", creationTime: "2026-11-18T10:00:00.000Z", creatorName: "Ada", creatorID: 1 };

/**
 * A version of the penguins scanned, a UDF that reads the scan's result and whose code was made from a file of a
 * repository, and a limit after it; beside them, a note.
 */
const content: WorkflowContent = {
  ...workflowContent(
    [operation("CSVFileScan", "scan"), operation("PythonUDFV2", "udf"), operation("Limit", "limit")],
    [
      readFile("penguins", "scan", "penguins.csv"),
      read("scan", "udf"),
      readCode("repo", "udf", "analysis.py", "count_points"),
      read("udf", "limit"),
    ],
    [version("penguins", 7, 1)]
  ),
  externalResources: [externalResource("repo", 21, "9f3b2c1")],
  notes: [note("note", { x: 50, y: 200 }, ada)],
};

/** The places of every node of a piece. */
const places = (piece: WorkflowPiece): Point[] => Object.values(placesOf(piece));

describe("pieceOf", () => {
  it("takes the selected nodes, each operation with its results, and every read into a selected operation", () => {
    const piece = pieceOf(content, ["penguins", "scan", "udf", "note"]);

    expect(piece.versions).toEqual(content.versions);
    expect(piece.operations.map(each => each.id)).toEqual(["scan", "udf"]);
    expect(piece.results.map(each => each.id)).toEqual(["scan:output-0", "udf:output-0"]);
    // The read of the repository, which is not copied, comes with the UDF that reads it; the read into the limit,
    // which is not copied either, stays behind.
    expect(piece.reads.map(each => each.id)).toEqual([
      "penguins->scan:fileName",
      "scan->udf:0",
      "repo->udf:code:analysis.py",
    ]);
    expect(piece.externalResources).toEqual([]);
    expect(piece.notes).toEqual(content.notes);
  });

  it("takes nothing that is not selected, and no result without the operation that makes it", () => {
    expect(pieceOf(content, [])).toEqual(emptyPiece);
    expect(pieceOf(content, ["scan:output-0", "scan->udf:0"])).toEqual(emptyPiece);
  });
});

describe("readPiece", () => {
  it("reads back what pieceText wrote", () => {
    const piece = pieceOf(content, ["penguins", "scan", "udf", "note"]);

    expect(readPiece(pieceText(piece))).toEqual(piece);
  });

  it("reads a piece that leaves out the parts it has none of", () => {
    const [limit] = workflowContent([operation("Limit", "limit")]).operations;
    const copied = JSON.stringify({ operations: [limit] });

    expect(readPiece(copied)).toEqual({ ...emptyPiece, operations: [limit] });
  });

  it.each([
    ["text that is not JSON", "select * from iris"],
    ["JSON that is not a piece of a workflow", '{"name": "Iris"}'],
    ["a piece with nothing in it", '{"operations": [], "notes": []}'],
    [
      "results alone, which come only with their operations",
      '{"results": [{"id": "r", "position": {"x": 0, "y": 0}}]}',
    ],
    ["a node without a place", '{"operations": [{"id": "x"}]}'],
    ["a node without an id", '{"versions": [{"position": {"x": 0, "y": 0}}]}'],
    ["a read without its ends", '{"notes": [{"id": "n", "position": {"x": 0, "y": 0}}], "reads": [{"id": "r"}]}'],
    ["a part that is not a list", '{"operations": {"id": "x", "position": {"x": 0, "y": 0}}}'],
    ["a list", "[1, 2]"],
  ])("finds no piece in %s", (_, text) => {
    expect(readPiece(text)).toBeUndefined();
  });
});

describe("freshPiece", () => {
  const piece = pieceOf(content, ["penguins", "scan", "udf", "note"]);

  it("gives every node and read a new id, each result its new operation's, and the reads the new ids of their ends", () => {
    const fresh = freshPiece(piece, content);

    const [scan, udf] = fresh.operations;
    expect(scan.id).toMatch(/^CSVFileScan-operator-/);
    expect(udf.id).toMatch(/^PythonUDFV2-operator-/);
    expect(scan.settings).toEqual(piece.operations[0].settings);
    expect(fresh.results).toEqual([
      expect.objectContaining({ id: resultIdOf(scan.id, "output-0"), operation: scan.id, port: "output-0" }),
      expect.objectContaining({ id: resultIdOf(udf.id, "output-0"), operation: udf.id, port: "output-0" }),
    ]);
    const [penguins] = fresh.versions;
    expect(penguins.id).toMatch(/^version-/);
    expect(penguins).toEqual({ ...content.versions[0], id: penguins.id, position: penguins.position });
    const [file, result, code] = fresh.reads;
    for (const each of fresh.reads) expect(each.id).toMatch(/^read-/);
    expect(file).toEqual({ ...piece.reads[0], id: file.id, resource: penguins.id, operation: scan.id });
    expect(result).toEqual({
      ...piece.reads[1],
      id: result.id,
      resource: resultIdOf(scan.id, "output-0"),
      operation: udf.id,
    });
    // The repository is not in the piece: the copy reads it where the workflow has it.
    expect(code).toEqual({ ...piece.reads[2], id: code.id, resource: "repo", operation: udf.id });
    const [copied] = fresh.notes;
    expect(copied.id).toMatch(/^note-/);
    expect(copied).toEqual({ ...content.notes[0], id: copied.id, position: copied.position });
  });

  it("gives a version of a result a new id, and the reads of it the new id", () => {
    const reading: WorkflowContent = {
      ...content,
      resultVersions: [resultVersion("counts", 40, 3)],
      reads: [...content.reads.filter(each => each.operation !== "limit"), readResultVersion("counts", "limit", 0)],
    };
    const copied = pieceOf(reading, ["counts", "limit"]);
    expect(readPiece(pieceText(copied))).toEqual(copied);

    const fresh = freshPiece(copied, reading);

    const [counts] = fresh.resultVersions;
    expect(counts.id).toMatch(/^result-version-/);
    expect(counts).toEqual({ ...reading.resultVersions[0], id: counts.id, position: counts.position });
    const [limit] = fresh.operations;
    expect(fresh.reads).toEqual([
      expect.objectContaining({ resource: counts.id, operation: limit.id, port: "input-0" }),
    ]);
  });

  it("puts the piece's top left corner where it is pasted, and moves all of it alike", () => {
    const fresh = freshPiece(piece, content, { x: 1000, y: 500 });

    const [before, after] = [places(piece), places(fresh)];
    expect(Math.min(...after.map(place => place.x))).toBe(1000);
    expect(Math.min(...after.map(place => place.y))).toBe(500);
    const moves = after.map((place, index) => ({ x: place.x - before[index].x, y: place.y - before[index].y }));
    expect(new Set(moves.map(move => `${move.x},${move.y}`)).size).toBe(1);
  });

  it("puts a piece pasted without a place beside where it was copied from, clear of what is there", () => {
    const once = freshPiece(piece, content);
    expect(once.operations[0].position).toEqual({ x: 40, y: 40 });

    // A second paste of the same piece does not land on the first.
    const withOnce = { ...content, operations: [...content.operations, ...once.operations] };
    const twice = freshPiece(piece, withOnce);
    expect(twice.operations[0].position).toEqual({ x: 80, y: 80 });
  });

  it("leaves out a read of what is neither in the piece nor on the workflow it is pasted into", () => {
    const fresh = freshPiece(pieceOf(content, ["scan", "udf"]), emptyContent);

    // The copy of the UDF still reads the copy of the scan's result; the version and the repository are elsewhere.
    expect(fresh.reads).toHaveLength(1);
    expect(fresh.reads[0]).toMatchObject({ resource: resultIdOf(fresh.operations[0].id, "output-0"), port: "input-0" });
  });

  it("leaves out a result whose operation the piece does not hold, and a read into such an operation", () => {
    const stray: WorkflowPiece = {
      ...piece,
      results: [
        ...piece.results,
        { id: "limit:output-0", operation: "limit", port: "output-0", kept: false, position: { x: 0, y: 0 } },
      ],
      reads: [...piece.reads, read("udf", "limit")],
    };

    const fresh = freshPiece(stray, content);

    expect(fresh.results).toHaveLength(2);
    expect(fresh.reads).toHaveLength(3);
  });
});
