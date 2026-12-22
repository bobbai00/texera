// Licensed to the Apache Software Foundation (ASF) under one
// or more contributor license agreements.  See the NOTICE file
// distributed with this work for additional information
// regarding copyright ownership.  The ASF licenses this file
// to you under the Apache License, Version 2.0 (the
// "License"); you may not use this file except in compliance
// with the License.  You may obtain a copy of the License at
//
//   http://www.apache.org/licenses/LICENSE-2.0
//
// Unless required by applicable law or agreed to in writing,
// software distributed under the License is distributed on an
// "AS IS" BASIS, WITHOUT WARRANTIES OR CONDITIONS OF ANY
// KIND, either express or implied.  See the License for the
// specific language governing permissions and limitations
// under the License.

// The content of a workflow (design/workflow-graph.md): the resources it reads and makes, and the
// operations that make each result. It is what a workflow's room holds, what saving the workflow
// keeps, and what is sent to compile it and to execute it. No route of the catalog carries it yet:
// the generators write its types for the services that edit, compile and execute workflows, as
// tspconfig.yaml keeps the types no route reaches.
import "./common.tsp";

namespace Texera;

@doc("A place on a workflow's canvas.")
model Point {
  x: float64;
  y: float64;
}

@doc("A version of a dataset or of a model on a workflow. It names the version by its ids, which a rename leaves as they are; the compiler finds the path its operators name it with. A read of it names the file it reads.")
model VersionNode {
  @doc("Its id on the workflow.")
  id: string;

  @doc("The dataset or the model.")
  rid: Rid;

  @doc("The version's number among the resource's versions.")
  vno: Vno;

  position: Point;
}

@doc("An external resource on a workflow, at one revision: a repository whose code operations were made from.")
model ExternalResourceNode {
  @doc("Its id on the workflow.")
  id: string;

  @doc("The external resource.")
  rid: Rid;

  @doc("Its name when it was put on the workflow.")
  name: string;

  @doc("The commit it is read at.")
  revision: string;

  position: Point;
}

@doc("A version of a result another workflow keeps, or this one, on a workflow. It names the version by its ids; the compiler reads the table the version holds, and a data port reads it as it reads a result made on the workflow.")
model ResultVersionNode {
  @doc("Its id on the workflow.")
  id: string;

  @doc("The result.")
  rid: Rid;

  @doc("The version's number among the result's versions.")
  vno: Vno;

  position: Point;
}

@doc("What one output port of an operation makes. Each output port of each operation makes one result, which comes and goes with the operation: the operation and the port are its one \"makes\" edge.")
model ResultNode {
  @doc("Its id on the workflow.")
  id: string;

  @doc("The operation that makes it, by its id.")
  operation: string;

  @doc("The output port that makes it, by the port's id.")
  port: string;

  @doc("Whether the workflow keeps it: each execution that computes it anew adds a version of it, which stays, to be looked at or read by another workflow.")
  kept: boolean;

  position: Point;
}

@doc("One data port of an operation, as its operator type describes it.")
model Port {
  @doc("Its side and its place on that side: input-0, output-1.")
  portID: string;

  @doc("What the operator type calls it.")
  displayName?: string;

  @doc("Whether an input port reads one result at most.")
  disallowMultiInputs?: boolean;

  @doc("Whether the port was added to an operation whose operator type allows more.")
  isDynamicPort?: boolean;
}

@doc("An operation: an operator, with its settings and its code, which makes results from what it reads.")
model OperationNode {
  @doc("Its id on the workflow, which is also its operator's id in an execution.")
  id: string;

  operatorType: string;
  operatorVersion: string;

  @doc("The name it goes by on the workflow. Left out, its operator type's name.")
  name?: string;

  @doc("The values of its operator type's settings, as the type's schema describes them. A setting that is a port takes its value from the read into that port instead.")
  settings: Record<unknown>;

  @doc("Its input data ports, which read results, in their order.")
  inputPorts: Port[];

  @doc("Its output ports, in their order: each makes one result.")
  outputPorts: Port[];

  @doc("Whether executions leave it out. It stays on the workflow, and so do its results.")
  disabled?: boolean;

  position: Point;
}

@doc("A resource that one input port of an operation reads: a \"reads\" edge.")
model Read {
  @doc("Its id on the workflow.")
  id: string;

  @doc("What is read: a version, an external resource, a result or a version of a result, by its id on the workflow.")
  resource: string;

  @doc("The operation that reads it, by its id.")
  operation: string;

  @doc("The port it is read into. A data port, by its id (input-0), reads results and versions of results. The other ports stand for a setting, and each takes one resource: setting:<key> is a setting that names a file or a version, such as a scan's file, and parameter:<name> a parameter of a UDF that takes a version. The code port, code, takes one read of an external resource for each file the operation's code was made from.")
  port: string;

  @doc("The file that is read: of a version, where the setting names a file; of an external resource, the file the code was made from.")
  file?: string;

  @doc("Of the file the code was made from, the function or the class it was made from.")
  symbol?: string;
}

@doc("A comment in a note.")
model NoteComment {
  content: string;
  creationTime: utcDateTime;
  creatorName: string;
  creatorID: Uid;
}

@doc("A note on a workflow: a thread of comments, at its place.")
model Note {
  @doc("Its id on the workflow.")
  id: string;

  comments: NoteComment[];
  position: Point;
}

@doc("How an execution passes rows on: as they come, or once each region is done.")
enum ExecutionMode {
  PIPELINED,
  MATERIALIZED,
}

@doc("How a workflow is executed.")
model WorkflowSettings {
  @doc("How many rows go from one operator to the next at once.")
  dataTransferBatchSize: int32;

  @doc("Left out, the site's default.")
  executionMode?: ExecutionMode;
}

@doc("A workflow's content: its resources, its operations, what each operation reads, its notes and its settings. Each id is unique in the content.")
model WorkflowContent {
  versions: VersionNode[];
  externalResources: ExternalResourceNode[];
  results: ResultNode[];
  resultVersions: ResultVersionNode[];
  operations: OperationNode[];
  reads: Read[];
  notes: Note[];
  settings: WorkflowSettings;
}
