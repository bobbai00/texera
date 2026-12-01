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

// The files of a resource as a tree of folders: those of a version of a dataset or of a model, as the File Service
// lists them, and those of the repository an external resource refers to, which the catalog lists by their paths. A
// page shows one file at a time, which its address names by its path from the tree's root.

/** A file or a folder. */
export type FileNode = ResourceFile | ResourceFolder;

export interface ResourceFile {
  type: "file";
  name: string;
  /** The path of its folder: a version's own folder and further, "/dataset/<owner>/<dataset>/<version>/notes". */
  parentDir: string;
  /** In bytes. */
  size: number;
}

export interface ResourceFolder {
  type: "directory";
  name: string;
  parentDir: string;
  children: FileNode[];
}

/** A file's whole path: what a version's file is downloaded and previewed by, "/dataset/<owner>/…/<version>/<file>". */
export function filePath({ parentDir, name }: ResourceFile): string {
  return `${parentDir}/${name}`;
}

/** The server lists names in reverse order; people look for folders first, then names from A to Z. */
export function foldersFirstThenByName(a: FileNode, b: FileNode): number {
  if (a.type !== b.type) return a.type === "directory" ? -1 : 1;
  return a.name.localeCompare(b.name);
}

/** Every file of a tree, in the order the tree shows them: each folder's files after its folders. */
export function filesInOrder(nodes: FileNode[]): ResourceFile[] {
  return nodes
    .toSorted(foldersFirstThenByName)
    .flatMap(node => (node.type === "directory" ? filesInOrder(node.children) : [node]));
}

/**
 * A file's path from the folder at the root of its tree, as the address names it: "penguins.csv", or
 * "2024/penguins.csv". The root is a version's own folder, or "" for a tree of paths (`treeOf`).
 */
export function pathFrom(root: string, file: ResourceFile): string {
  return filePath(file).slice(root.length + 1);
}

/** The file a tree shows first: its README at the top, as a repository does, or else its first file. */
export function firstFileOf(nodes: FileNode[]): ResourceFile | undefined {
  return readmeOf(nodes) ?? filesInOrder(nodes).at(0);
}

/** The README at the top of a tree, if it has one. */
export function readmeOf(nodes: FileNode[]): ResourceFile | undefined {
  const readme = nodes.find(node => node.type === "file" && /^readme(\.(md|markdown|txt))?$/i.test(node.name));
  return readme?.type === "file" ? readme : undefined;
}

/**
 * The tree of files that are listed by their paths from a root, such as "src/analysis.py": each folder once, with
 * what is in it. Its root is "", so a file's path from the root (`pathFrom("", file)`) is the path it was listed by.
 */
export function treeOf(files: readonly { path: string; size: number }[]): FileNode[] {
  const top: FileNode[] = [];
  const folders = new Map<string, ResourceFolder>();
  /** What the folder at this path holds, made with the folders above it the first time it is asked for. */
  const inside = (path: string): FileNode[] => {
    if (path === "") return top;
    const known = folders.get(path);
    if (known) return known.children;
    const cut = path.lastIndexOf("/");
    const folder: ResourceFolder = {
      type: "directory",
      name: path.slice(cut + 1),
      parentDir: path.slice(0, cut),
      children: [],
    };
    folders.set(path, folder);
    inside(folder.parentDir).push(folder);
    return folder.children;
  };
  for (const { path, size } of files) {
    const segments = path.split("/").filter(segment => segment !== "");
    const name = segments.pop();
    if (name === undefined) continue;
    const parentDir = segments.map(segment => `/${segment}`).join("");
    inside(parentDir).push({ type: "file", name, parentDir, size });
  }
  return top;
}
