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
import { type FileNode, filePath, filesInOrder, firstFileOf, pathFrom, readmeOf, treeOf } from "./files";

const version = "/dataset/texera/iris/v2";

/** A version's files as the File Service lists them: names from Z to A, folders among them. */
const listed: FileNode[] = [
  {
    type: "directory",
    name: "notes",
    parentDir: version,
    children: [{ type: "file", name: "methods.md", parentDir: `${version}/notes`, size: 9 }],
  },
  { type: "file", name: "iris.csv", parentDir: version, size: 11 },
  { type: "file", name: "README.md", parentDir: version, size: 7 },
];

describe("the files of a tree", () => {
  it("are in the order the tree shows them: each folder's files after its folders, then by name", () => {
    expect(filesInOrder(listed).map(filePath)).toEqual([
      `${version}/notes/methods.md`,
      `${version}/iris.csv`,
      `${version}/README.md`,
    ]);
  });

  it("are named from the root of the tree, as an address names one", () => {
    expect(filesInOrder(listed).map(file => pathFrom(version, file))).toEqual([
      "notes/methods.md",
      "iris.csv",
      "README.md",
    ]);
  });

  it("show the README at the top first, and else the first file", () => {
    expect(readmeOf(listed)?.name).toBe("README.md");
    expect(firstFileOf(listed)?.name).toBe("README.md");
    const withoutReadme = listed.filter(node => node.name !== "README.md");
    expect(readmeOf(withoutReadme)).toBeUndefined();
    expect(firstFileOf(withoutReadme)?.name).toBe("methods.md");
    // A README in a folder is not the tree's.
    expect(readmeOf([listed[0]])).toBeUndefined();
  });
});

describe("a tree of files listed by their paths", () => {
  const tree = treeOf([
    { path: "README.md", size: 96 },
    { path: "brainglobe_utils/brainmapper/analysis.py", size: 412 },
    { path: "brainglobe_utils/general/system.py", size: 10 },
    { path: "brainglobe_utils/__init__.py", size: 0 },
  ]);

  it("has each folder once, with what is in it, under the folder it is in", () => {
    expect(tree).toEqual([
      { type: "file", name: "README.md", parentDir: "", size: 96 },
      {
        type: "directory",
        name: "brainglobe_utils",
        parentDir: "",
        children: [
          {
            type: "directory",
            name: "brainmapper",
            parentDir: "/brainglobe_utils",
            children: [{ type: "file", name: "analysis.py", parentDir: "/brainglobe_utils/brainmapper", size: 412 }],
          },
          {
            type: "directory",
            name: "general",
            parentDir: "/brainglobe_utils",
            children: [{ type: "file", name: "system.py", parentDir: "/brainglobe_utils/general", size: 10 }],
          },
          { type: "file", name: "__init__.py", parentDir: "/brainglobe_utils", size: 0 },
        ],
      },
    ]);
  });

  it("names each file from its root by the path it was listed by", () => {
    expect(filesInOrder(tree).map(file => pathFrom("", file))).toEqual([
      "brainglobe_utils/brainmapper/analysis.py",
      "brainglobe_utils/general/system.py",
      "brainglobe_utils/__init__.py",
      "README.md",
    ]);
  });

  it("reads repeated and trailing slashes as none, and leaves out a path that names no file", () => {
    expect(
      treeOf([
        { path: "/docs//guide.md", size: 3 },
        { path: "", size: 0 },
        { path: "/", size: 0 },
      ])
    ).toEqual([
      {
        type: "directory",
        name: "docs",
        parentDir: "",
        children: [{ type: "file", name: "guide.md", parentDir: "/docs", size: 3 }],
      },
    ]);
  });

  it("is empty for no files", () => {
    expect(treeOf([])).toEqual([]);
  });
});
