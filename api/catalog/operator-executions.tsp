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

// What an execution recorded of each operation of a workflow (design/workflow-graph.md, "Step 4: An Operation Is A
// Record"). The Dashboard records each operation of an execution's plan as it creates the execution, executed or
// reused, and how each ended as it closes it. The rest is kept where it was already: the operation as it ran is its
// node in the version of the workflow that the execution ran, what it read is that version's reads, what it made is
// what its output ports gave, and who asked for the execution, who approved it and the chat message are the
// execution's own. These routes put that together: the executions of an operation, newest first, and the history of
// what one made, run by run.
//
// What an execution recorded is read by whoever created it, and by whoever owns the workflow or was given access to
// it, as the Dashboard has it (ExecutionRecords.mayRead): seeing a public workflow is not enough, since an error can
// quote what a run read from a private dataset. The words of the chat message an execution answers are read only by
// whoever may read the chat, and its computing unit is named only to whoever may see the unit.
import "@typespec/http";
import "@typespec/openapi";
import "../common.tsp";
import "./core.tsp";
import "./kinds/conversation.tsp";
import "./kinds/execution.tsp";

using Http;
using OpenAPI;

namespace Texera;

@doc("An operation of a workflow in one execution.")
model OperatorExecutionRef {
  @doc("The workflow.")
  workflow: Rid;

  eid: int32;

  @doc("The operation's id in the workflow.")
  operatorId: string;
}

@doc("The chat message an execution answers: the agent asked for the execution in a chat, for the person who sent the message.")
model ExecutionMessage {
  @doc("The chat.")
  conversation: Rid;

  @doc("The message's place in the chat, starting at 1.")
  seq: int32;

  @doc("The message itself, for a caller who may read the chat.")
  message?: Message;
}

@doc("What an operation read in an execution: a read of the version of the workflow that ran.")
model OperatorRead {
  @doc("The port it is read into: a data port by its id (input-0), setting:<key>, parameter:<name> or code.")
  port: string;

  @doc("What is read, by its id in the version: a version of a dataset or a model, an external resource, a result the workflow makes, or a version of a result a workflow keeps.")
  node: string;

  @doc("The resource read, for all but a result the workflow makes.")
  rid?: Rid;

  kind?: ResourceKind;

  @doc("The resource's name, for one the caller may read.")
  name?: string;

  @doc("Which version of it, for a dataset, a model or a result a workflow keeps.")
  vno?: Vno;

  @doc("The file read: of a version, where the setting names a file; of an external resource, the file the code was made from.")
  file?: string;

  @doc("For code made from an external resource: the function or the class in the file.")
  symbol?: string;

  @doc("For an external resource: the commit its code was read at.")
  revision?: string;

  @doc("For a result the workflow makes: the operation that makes it, by its id.")
  operation?: string;

  @doc("What made the rows read. Of a result the workflow makes: the operation that makes it, in this execution or in the earlier one whose kept result this one reused. Of a version of a result a workflow keeps: the operation of the execution that made the version, while that execution is there.")
  madeBy?: OperatorExecutionRef;
}

@doc("What one output port of an operation gave in an execution.")
model OperatorOutput {
  @doc("The result, by its id in the version.")
  node: string;

  @doc("The output port, counting from 0.")
  port: int32;

  @doc("How many rows it has, once it is complete.")
  rows?: int64;

  @doc("The earlier execution whose kept result this one reused, where it did not compute it.")
  reusedFrom?: int32;

  @doc("The version of the kept result it became, where the workflow keeps the result and this execution computed it anew.")
  version?: Version;
}

@doc("What the Python of an operation ran in: a version of an environment, and the build made of it.")
model ExecutionEnvironment {
  @doc("The environment, while it is there.")
  environment?: Rid;

  @doc("What the environment was called when the execution was created.")
  name: string;

  vno: Vno;

  @doc("The Python the build runs, such as 3.12.11, while the build is kept.")
  python?: string;

  @doc("Whether the build was made for GPUs, while it is kept.")
  gpu?: boolean;
}

@doc("What an execution recorded of one operation of a workflow: the operation as it ran, whether the execution computed it or reused a result kept before, how it ended, what it read and made, where it ran, and who asked for the execution and who approved it.")
model OperatorExecution {
  ...OperatorExecutionRef;

  @doc("The version of the workflow the execution ran, which has the operation as it ran.")
  vno: Vno;

  @doc("The operation's operator type, as it ran.")
  operatorType: string;

  operatorVersion: string;

  @doc("The name the operation went by, where it was given one.")
  name?: string;

  @doc("The values of its settings as it ran, its code among them for an operation whose code is written in Texera.")
  settings: Record<unknown>;

  @doc("Whether the execution read the result an earlier one kept of the operation instead of computing it.")
  reused: boolean;

  @doc("How the operation ended: completed, failed or killed. Absent while the execution is under way, and where how it ended could not be read.")
  outcome?: ExecutionState;

  @doc("What the operation failed with, where it failed.")
  error?: string;

  @doc("When the execution was created.")
  startedAt: utcDateTime;

  @doc("When the execution ended; absent while it is under way.")
  endedAt?: utcDateTime;

  @doc("Who asked for the execution: a person in Texera, or the person the agent asked for it for.")
  askedBy?: UserRef;

  @doc("The agent that asked for the execution, by name. Absent for a person's own.")
  agent?: string;

  @doc("The chat message the execution answers, where the agent asked for it in a chat.")
  askedIn?: ExecutionMessage;

  @doc("Who approved the execution, where the agent asked for it and someone was asked.")
  approvedBy?: UserRef;

  @doc("The computing unit it was executed on, when the caller may see it.")
  computingUnit?: ResourceRef;

  @doc("What its Python ran in, for an operation that runs Python.")
  environment?: ExecutionEnvironment;

  @doc("What it read, in the order of the version's reads.")
  reads: OperatorRead[];

  @doc("What each of its output ports gave, in the order of the ports.")
  outputs: OperatorOutput[];
}

model OperatorExecutionPage is Page<OperatorExecution>;

@doc("The history of what an operation made in an execution, from its own record back to what it began from.")
model OperatorExecutionHistory {
  items: OperatorExecution[];
}

@doc("The operation of a workflow that a path names.")
model OperatorPath {
  @doc("The rid of the workflow.")
  @path
  rid: Rid;

  @doc("The operation's id in the workflow.")
  @path
  operatorId: string;
}

namespace Routes {
  @tag("Operator Executions")
  @route("/workflows/{rid}")
  interface OperatorExecutionRoutes {
    @doc("The executions of an operation of a workflow, newest first, each with what it recorded of the operation: all of them for whoever owns the workflow or was given access to it, and only their own for anyone else who may read it. The words of the chat message an execution answers reach only a caller who may read the chat.")
    @operationId("listOperatorExecutions")
    @get
    @route("/operators/{operatorId}/executions")
    @extension("x-texera-permission", "read")
    @extension(
      "x-mcp",
      #{
        tool: "list_operator_executions",
        description: "List the executions of an operation of a workflow, newest first, each with what it recorded: the operation as it ran, with its settings and code, what it read and made, whether it was computed or an earlier result was reused, how it ended, where it ran, who asked for the execution, through which agent, and who approved it. Use it to say what an operation did before, or why it failed.",
        readOnlyHint: true,
      }
    )
    list(...OperatorPath, ...Paging): OperatorExecutionPage | Error;

    @doc("The history of what an operation made in an execution: its record, then, for each result it read, the record of the operation that made the rows it read, in that execution or in the earlier one whose kept result it reused, and so on, run by run, back to the versions of datasets and models it began from. Each record is there once, before those of what it read. A record the caller may not read, of an execution they did not create of a workflow they were not given access to, is left out, and the read that names it stays. The caller must be able to read the execution asked for.")
    @operationId("getOperatorExecutionHistory")
    @get
    @route("/executions/{eid}/operators/{operatorId}/history")
    @extension("x-texera-permission", "read")
    @extension(
      "x-mcp",
      #{
        tool: "get_operator_execution_history",
        description: "Get how the result an operation made in an execution came to be: the record of the operation, then of each operation whose result it read, run by run, back to the versions of datasets and models it began from. Use it to say where a result comes from, and who asked for and approved each run behind it.",
        readOnlyHint: true,
      }
    )
    history(
      ...ExecutionPath,
      @doc("The operation's id in the workflow.") @path operatorId: string,
    ): OperatorExecutionHistory | Error;
  }
}
