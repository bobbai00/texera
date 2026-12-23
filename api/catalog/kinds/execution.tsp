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

// execution: a workflow executed on a computing unit. An execution is not a resource of the
// catalog yet: it has an id of its own (eid) and is reached under its workflow. These routes
// are for a caller who is not at the workflow's canvas, such as an agent: it executes the
// workflow as it stands, reads how the execution went, and reads the results it kept.
//
// An execution takes as long as the workflow does, and a request does not. So executing
// waits a short while for the execution to end, and otherwise answers with the execution as
// it stands, still under way: reading it again later says how it went. Nothing is pushed to
// the caller.
//
// The Resource Catalog Service answers these routes, as it does every route of the contract:
// it checks that the caller may read the workflow, and hands the request to the shared
// editing service, which only it calls for them. That service holds the workflow as it is
// being edited, makes the plan of that, and has the Dashboard Service create the execution,
// whose plan goes to the computing unit that executes it (see
// frontend-react/shared-editing-service/execution-api.ts).
//
// On a deployment that keeps an execution's results in a warehouse of its user's, the
// execution keeps them in the first of the caller's. A request names none: a warehouse is
// not a resource of the catalog yet, so a caller has no way to find one to name.
import "@typespec/http";
import "@typespec/openapi";
import "../../common.tsp";
import "../core.tsp";

using Http;
using OpenAPI;

namespace Texera;

@doc("How an execution, or an operator in it, stands. An execution that an agent asked for in manual mode is waiting until a person approves it. It is under way while initializing, running or paused, and it has ended once completed, failed or killed, which is what stopping it or declining it does.")
enum ExecutionState {
  waiting,
  initializing,
  running,
  paused,
  completed,
  failed,
  killed,
}

@doc("What one operator did in an execution, as it was last recorded.")
model ExecutionOperator {
  @doc("The operator's id in the workflow.")
  operatorId: string;

  @doc("The operator's name on the canvas.")
  name: string;

  state: ExecutionState;

  @doc("How many rows it has taken in. None where its result was taken from an earlier execution, which kept it, and not computed again.")
  inputRows: int64;

  @doc("How many rows it has put out. None where it was not computed, because the result of an operator after it was taken from an earlier execution.")
  outputRows: int64;

  @doc("What it failed with, of Python code the whole traceback; or, where the workflow cannot be executed as it is because of the operator, what is wrong with it.")
  error?: string;

  @doc("What it warned of while it was executed, such as rows of a file it could not read.")
  warnings?: string[];
}

@doc("A column of a result.")
model ResultColumn {
  name: string;

  @doc("The type of its values, such as string, integer or double.")
  type: string;
}

@doc("Rows of a result that an execution kept.")
model ExecutionResult {
  @doc("The result, by its id on the workflow.")
  result: string;

  @doc("Its columns. None for a chart.")
  columns: ResultColumn[];

  @doc("How many rows the whole result has. None for a chart.")
  totalRows: int64;

  @doc("True for a chart: it has no rows to read, and is looked at in Texera.")
  chart?: boolean;

  @doc("Why a chart could not be drawn, in its own words, such as a column it needs that was not named. An operator whose chart could not be drawn still completes.")
  notDrawn?: string;

  // Last, so that a reader who cuts a long answer short still has what comes before.
  @doc("The rows, each with its values by the columns' names. A long value is cut to a preview. None for a chart.")
  rows: Record<unknown>[];
}

@doc("An execution of a workflow, as it stands when it is read.")
model Execution {
  eid: int32;

  @doc("The workflow it executes.")
  workflow: Rid;

  state: ExecutionState;

  @doc("Why it failed or was killed, where there is a reason to give.")
  error?: string;

  startedAt: utcDateTime;

  @doc("When it ended; absent while it is under way.")
  endedAt?: utcDateTime;

  @doc("Who started it, by name: the person who asked for it, or the person the agent asked for it for.")
  startedBy?: string;

  @doc("The agent that asked for it, by name. Absent for a person's own.")
  agent?: string;

  @doc("The computing unit it is executed on.")
  computingUnit?: Rid;

  @doc("The result it executes up to, by its id on the workflow. Absent for an execution of the whole workflow.")
  target?: string;

  @doc("What each operator did so far, for the operators that have started. Where the workflow cannot be executed as it is, the operators that are wrong, each with what is wrong with it.")
  operators: ExecutionOperator[];

  @doc("The first rows of the result it executed up to, once it has completed, for a caller who may read them.")
  result?: ExecutionResult;
}

@doc("What executing a workflow asks for.")
model ExecuteWorkflow {
  @doc("The rid of the computing unit to execute the workflow on: one that is running and that the caller may use.")
  computingUnit: Rid;

  @doc("The result to execute up to, by its id on the workflow, or by the id of the operation that makes it, for its first result: that operation is executed with every one it is made from, and no other. Left out, the whole workflow is executed.")
  result?: string;

  @doc("How many seconds to wait for the execution to end before answering, from 0 to 50. Left out, 30.")
  waitSeconds?: int32;
}

@doc("The execution that a path names.")
model ExecutionPath {
  @doc("The rid of the workflow.")
  @path
  rid: Rid;

  @doc("The id of the execution.")
  @path
  eid: int32;
}

namespace Routes {
  @tag("Executions")
  @route("/workflows/{rid}/executions")
  interface ExecutionRoutes {
    @doc("Execute a workflow as it stands on a computing unit, and wait a short while for the execution to end. The caller must be able to read the workflow and to use the unit. An execution that an agent asks for in manual mode waits until a person approves it, the caller or anyone who may change the workflow, and then executes the workflow as it stood when it was asked for.")
    @operationId("executeWorkflow")
    @post
    @extension("x-texera-permission", "read")
    @extension(
      "x-mcp",
      #{
        tool: "execute_workflow",
        description: "Execute a workflow as it stands now on a computing unit, whole or up to one result, and get the execution back: its eid, its state, what each operator did, and, once it has completed, the first rows of the result you named. It waits up to waitSeconds for the execution to end. One whose state is waiting starts once a person approves it in Texera: say so to whoever you work for, and read it again with get_execution. A newer one you ask for takes its place. One that is still initializing or running goes on: read it again too. While an execution of the workflow is under way no second one starts, and the answer is the one under way, which says who started it. A result that an earlier execution of the caller's kept, and that would come out the same, is not computed again: its operator then counts no rows in, and the operators before it count none at all.",
        readOnlyHint: false,
        destructiveHint: false,
        idempotentHint: false,
      }
    )
    execute(
      @doc("The rid of the workflow.")
      @path
      rid: Rid,

      ...ConversationContext,
      ...AgentContext,
      @body body: ExecuteWorkflow,
    ): Execution | Error;

    @doc("Read an execution of a workflow as it stands, waiting a while for it to end where the request asks for that.")
    @operationId("getExecution")
    @get
    @route("/{eid}")
    @extension("x-texera-permission", "read")
    @extension(
      "x-mcp",
      #{
        tool: "get_execution",
        description: "Read an execution of a workflow: its state, why it failed, who started it, how many rows each operator took in and put out, and, once it has completed, the first rows of the result it executed up to. With waitSeconds it first waits, up to that long, for an execution that is waiting for approval, initializing or running to end or to be paused. One that a person declined is killed, and its error says who declined it. A paused execution goes on only once someone resumes it in Texera. An operator that counts no rows in may have its result from an earlier execution, which kept it.",
        readOnlyHint: true,
      }
    )
    get(
      ...ExecutionPath,

      @doc("How many seconds to wait for the execution to end or to be paused before answering, from 0 to 50. Left out, it answers at once.")
      @query
      waitSeconds?: int32,

      ...ConversationContext,
      ...AgentContext,
    ): Execution | Error;

    @doc("Read a page of a result that an execution kept. The caller must have started the execution, or be able to use the computing unit it was executed on.")
    @operationId("readExecutionResult")
    @get
    @route("/{eid}/results/{result}")
    @extension("x-texera-permission", "read")
    @extension(
      "x-mcp",
      #{
        tool: "read_execution_result",
        description: "Read rows of a result that an execution kept: its columns, one page of its rows, and how many rows it has in all. An execution keeps the result it executed up to, those that no operator it executed reads, and those the workflow keeps. A chart has no rows to read: it is looked at in Texera, and the answer says why where it could not be drawn.",
        readOnlyHint: true,
      }
    )
    readResult(
      ...ExecutionPath,

      @doc("The result, by its id on the workflow.")
      @path
      result: string,

      @doc("Which page of the rows, from 1. Left out, the first.")
      @query
      page?: int32,

      @doc("How many rows a page has, at most 200. Left out, 20.")
      @query
      limit?: int32,

      ...ConversationContext,
      ...AgentContext,
    ): ExecutionResult | Error;
  }
}
