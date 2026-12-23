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

// Working on a workflow without being at its canvas, as an agent does: reading its graph, changing it, and finding
// what it can be built from (design/workflow-graph.md, "Step 5"). Texera's own agent and an agent outside Texera use
// these same routes, each of which is an MCP tool.
//
// The graph is told here as an agent reads and writes it: an operation with its settings, what it reads by port, and
// what it makes. Where the nodes stand, their notes and the ports an operator type defines are the canvas's, which the
// whole content of a workflow has (workflow.tsp).
//
// The Resource Catalog Service answers these routes: it checks the caller, and hands the request to the shared editing
// service, which has the workflow as it is being edited, saved or not. A change made here is a change in the workflow's
// room: everyone who has the workflow open sees it at once (see frontend-react/shared-editing-service/graph-api.ts).
import "@typespec/http";
import "@typespec/openapi";
import "../../common.tsp";
import "../core.tsp";
import "./execution.tsp";

using Http;
using OpenAPI;

namespace Texera;

@doc("What a resource on a workflow is: a version of a dataset or a model, a version of a result that a workflow keeps, or an external resource at one commit.")
enum WorkflowResourceKind {
  version,
  resultVersion: "result-version",
  externalResource: "external-resource",
}

@doc("A resource on a workflow, which operations read. The results the workflow makes are with the operations that make them.")
model WorkflowResource {
  @doc("Its id on the workflow.")
  id: string;

  kind: WorkflowResourceKind;

  @doc("The rid of the dataset, the model, the result or the external resource.")
  rid: Rid;

  @doc("Which version of it. An external resource has none.")
  vno?: Vno;

  @doc("An external resource's name.")
  name?: string;

  @doc("The commit an external resource is read at.")
  revision?: string;
}

@doc("One thing that an operation reads into a port. Into a data port: a result, by `result` alone. Into a setting or a parameter that takes a version: `rid` and `vno`, and `file` where the port reads one file of it. Into the code port: `rid` and `file` of an external resource, and `symbol` where one function or class is meant.")
model OperationRead {
  @doc("For a data port: the result to read, by its id. In a batch, also an operation's id or the name the batch gives a new operation, for its first result; and, for another of a new operation's results, that name with the output port, as new1:output-1. A version of a kept result that the workflow has is read the same way, by its id.")
  result?: string;

  @doc("For a setting or a parameter: the rid of the dataset or the model whose version is read. For the code port: the rid of the external resource.")
  rid?: Rid;

  @doc("For a setting or a parameter: which version of the dataset or the model.")
  vno?: Vno;

  @doc("For a setting that names a file: the file of the version, by its path in it. For the code port: the file of the external resource, such as src/fit.py.")
  file?: string;

  @doc("For the code port: the function or the class in the file whose work the operation does.")
  symbol?: string;
}

@doc("A result an operation makes.")
model OperationResult {
  @doc("Its id on the workflow, by which it is read and executed up to.")
  id: string;

  @doc("Whether the workflow keeps it: each execution that computes it anew adds a version of it.")
  kept: boolean;

  @doc("Its columns, where the workflow compiles as far as it.")
  columns?: ResultColumn[];

  @doc("The newest execution of the caller's that has this result as the workflow would make it now: its rows are read with that execution's id. Absent where there is none, as after a change to what it is made from.")
  execution?: int32;

  @doc("How many rows it has in that execution.")
  rows?: int64;
}

@doc("An operation of a workflow: an operator with its settings, what it reads, and the results it makes.")
model WorkflowOperation {
  @doc("Its id on the workflow, which is also its operator's id in an execution.")
  id: string;

  @doc("Its operator type, such as CSVFileScan.")
  operatorType: string;

  @doc("The name it goes by on the canvas.")
  name?: string;

  @doc("The values of its settings. A setting that a version is read into is not among them: the read is.")
  settings: Record<unknown>;

  @doc("What it reads, by port: input-0, input-1 and so on, setting:<key>, parameter:<name>, or code.")
  reads: Record<OperationRead[]>;

  @doc("The results it makes, one for each of its output ports.")
  results: OperationResult[];

  @doc("True for an operation that executions leave out. Only a person turns that off, on the canvas.")
  disabled?: boolean;

  @doc("Why it cannot be executed as it is, as the canvas says it.")
  problem?: string;
}

@doc("A workflow as it is being edited: the resources on it, and its operations, each after those it reads from.")
model WorkflowGraph {
  workflow: Rid;
  resources: WorkflowResource[];
  operations: WorkflowOperation[];

  @doc("Why the columns and the problems that only compiling finds are missing, where the workflow could not be compiled.")
  notCompiled?: string;
}

@doc("An operation to write in a batch: a new one, or a change to one the workflow has.")
model WrittenOperation {
  @doc("An operation the workflow has: its id. A new one: a name for it in this batch that nothing on the workflow has, such as new1. Other operations of the batch read it by that name. The name holds in this batch alone: the answer gives the id that a later batch reads or changes it by.")
  id: string;

  @doc("The operator type of a new operation, such as CSVFileScan: an entry with one adds an operation. Left out for an operation the workflow has, which keeps its type.")
  operatorType?: string;

  @doc("What the operation does, in at most five words: its name on the canvas. Give one for a new operation.")
  name?: string;

  @doc("Its settings, as get_operator_schemas describes them. For an operation the workflow has, only those to change: the others stay as they are, and null clears one. Never a path: a version, or a file of one, is read into a port instead.")
  settings?: Record<unknown>;

  @doc("What it reads, by port, in place of what it read there. An empty list reads nothing there, and a port left out keeps its reads. A data port reads results: {\"input-0\": [{\"result\": \"new1\"}]}. `setting:fileName` reads the file that a scan loads: {\"setting:fileName\": [{\"rid\": 12, \"vno\": 3, \"file\": \"sales.csv\"}]}. `setting:datasetVersionPath` reads a whole version, and so does `parameter:<name>`, a UDF's parameter that takes one: [{\"rid\": 12, \"vno\": 3}]. `code` reads the files of an external resource whose work the operation does: [{\"rid\": 40, \"file\": \"src/fit.py\", \"symbol\": \"fit\"}]. A port reads each thing once.")
  reads?: Record<OperationRead[]>;
}

@doc("A change to a workflow, as one batch.")
model WorkflowEdit {
  @doc("The operations to write: new ones, and changes to ones the workflow has.")
  operations?: WrittenOperation[];

  @doc("What to delete, by its id: operations, with their results and the reads of them, and resources, with the reads of them.")
  delete?: string[];
}

@doc("An operation as a batch left it, without its settings, which are as the batch wrote them over what they were.")
model EditedOperation {
  ...OmitProperties<WorkflowOperation, "settings">;

  @doc("The name the batch gave it, for an operation the batch added.")
  writtenAs?: string;
}

@doc("What a batch did, once it is made and saved.")
model EditedWorkflow {
  workflow: Rid;

  @doc("The version of the workflow it was saved as.")
  version?: Vno;

  @doc("The operations it wrote, and those that lost what they read as the batch deleted it, each as it now stands.")
  operations: EditedOperation[];

  @doc("The resources taken off the workflow because nothing reads them any more.")
  takenOff: WorkflowResource[];

  @doc("Why the columns and the problems that only compiling finds are missing, where the workflow could not be compiled.")
  notCompiled?: string;
}

@doc("A type an operation can have.")
model OperatorType {
  @doc("The type, as an operation names it.")
  operatorType: string;

  @doc("What a person calls it.")
  name: string;

  @doc("What an operation of the type does.")
  description: string;
}

@doc("Every operator type, by name.")
model OperatorTypeList {
  items: OperatorType[];
}

@doc("The settings and the ports of an operator type.")
model OperatorTypeSchema {
  @doc("The type, as an operation names it.")
  operatorType: string;

  @doc("What an operation of the type does.")
  description: string;

  @doc("Its settings by their keys, each with its JSON schema: its type, its allowed values and its default. A setting that a version is read into is among the ports instead.")
  settings: Record<unknown>;

  @doc("The keys of the settings it cannot do without.")
  required: string[];

  @doc("The ports that reads go into, each with what it reads.")
  ports: Record<string>;
}

@doc("The settings and the ports of the operator types that were asked for.")
model OperatorTypeSchemaList {
  items: OperatorTypeSchema[];
}

namespace Routes {
  @tag("Workflow Graphs")
  @route("/workflows/{rid}/graph")
  interface WorkflowGraphRoutes {
    @doc("Read a workflow as it is being edited: the resources on it, and each operation with its settings, what it reads, what it makes and what is wrong with it.")
    @operationId("getWorkflowGraph")
    @get
    @extension("x-texera-permission", "read")
    @extension(
      "x-mcp",
      #{
        tool: "get_workflow",
        description: "Get a workflow as it is now, with what people and agents are changing on it: the versions and the external resources it reads, then its operations, each after those it reads from, with its type, its name, its settings, what it reads into each port, the results it makes with their columns, and why it cannot be executed, where it cannot. A result that an execution of yours still has says which execution and how many rows: read them with read_execution_result.",
        readOnlyHint: true,
      }
    )
    read(
      @doc("The rid of the workflow.")
      @path
      rid: Rid,

      ...ConversationContext,
      ...AgentContext,
    ): WorkflowGraph | Error;

    @doc("Change a workflow with one batch: operations to write, new ones and changes to ones it has, each with what it reads, and what to delete. The batch is checked as a whole and made as one change, which everyone who has the workflow open sees at once, and is saved before the answer. A batch with a mistake changes nothing, and the refusal names every mistake.")
    @operationId("editWorkflow")
    @patch
    @extension("x-texera-permission", "write")
    @extension(
      "x-mcp",
      #{
        tool: "edit_workflow",
        description: """
          Change a workflow with one batch: operations to write, new ones and changes to ones it has, each with what it reads, and what to delete. Write everything that belongs together in one call, such as a whole pipeline from the file it loads to its chart. The batch is checked as a whole and made as one change, which everyone who has the workflow open sees at once. A batch with a mistake changes nothing, and the answer names each mistake: fix them and send the whole batch again. Call get_operator_schemas first for the settings of the types you write.
          
          Editing executes nothing. The answer gives each operation as it now stands: its id, the results it makes with their columns, and why it cannot be executed, where it cannot. Name an operation by that id in every later call, never by the name a batch gave it. Fix what the answer says before you execute.
          
          A version of a dataset or of a model is named by its rid and its vno, and is read into a port of the operation. Never write a path into a setting or a parameter.
          
          Examples:
          1. Build a pipeline: {"rid": 7, "operations": [{"id": "new1", "operatorType": "CSVFileScan", "name": "Load fruit sales", "reads": {"setting:fileName": [{"rid": 12, "vno": 3, "file": "sales.csv"}]}}, {"id": "new2", "operatorType": "Filter", "name": "Keep 2024", "reads": {"input-0": [{"result": "new1"}]}, "settings": {"predicates": [...]}}]}
          2. Change one operation and delete another: {"rid": 7, "operations": [{"id": "Filter-operator-...", "settings": {"predicates": [...]}}], "delete": ["Aggregate-operator-..."]}
          
          An operation's results go with it, and so do the reads of them. A resource that an operation read before the batch, and that nothing reads after it, is taken off the workflow.
          """,
        readOnlyHint: false,
        destructiveHint: true,
        idempotentHint: false,
      }
    )
    edit(
      @doc("The rid of the workflow.")
      @path
      rid: Rid,

      ...ConversationContext,
      ...AgentContext,
      @body body: WorkflowEdit,
    ): EditedWorkflow | Error;
  }

  @tag("Operator Types")
  interface OperatorTypeRoutes {
    @doc("List every operator type with what it does.")
    @operationId("listOperatorTypes")
    @route("/operator-types")
    @get
    @extension("x-texera-permission", "list")
    @extension(
      "x-mcp",
      #{
        tool: "list_operator_types",
        description: "List every operator type, each with what an operation of the type does. Call it once, before you first choose operator types.",
        readOnlyHint: true,
      }
    )
    list(): OperatorTypeList | Error;

    @doc("Read the settings and the ports of operator types.")
    @operationId("getOperatorSchemas")
    @route("/operator-schemas")
    @get
    @extension("x-texera-permission", "list")
    @extension(
      "x-mcp",
      #{
        tool: "get_operator_schemas",
        description: "Get the settings of one or more operator types: which are required, and each one's type, allowed values and default; and the ports of an operation of the type, each with what it reads. Call it once for all the types you need, before you write operations of types you have not used yet.",
        readOnlyHint: true,
      }
    )
    schemas(
      @doc("The operator types, as list_operator_types names them, such as Aggregate. At most 20.")
      @query(#{ explode: true })
      @minItems(1)
      @maxItems(20)
      operatorTypes: string[],
    ): OperatorTypeSchemaList | Error;
  }
}
