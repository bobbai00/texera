// Generated from the Texera API contract (api/) by api/scripts/generate-tables.ts. Do not edit.

/** One MCP tool: an operation of the Texera API that the contract marks with x-mcp. */
export interface Tool {
  /** The tool's name, in snake_case. */
  name: string;
  /** What the tool is for, as an agent reads it. */
  description: string;
  /** Whether the tool only reads. */
  readOnly: boolean;
  /** Whether the tool may undo or remove something, where the contract says. */
  destructive?: boolean;
  /** Whether calling the tool again with the same arguments changes nothing more, where the contract says. */
  idempotent?: boolean;
  /** The operation the tool calls, by its id in the contract. */
  operationId: string;
  method: "GET" | "POST" | "PUT" | "PATCH" | "DELETE";
  /** The operation's path under the API's root, with its parameters in braces. */
  path: string;
  /** The arguments that fill the path, in its order. */
  pathParams: string[];
  /** The arguments that go into the query. */
  queryParams: string[];
  /** The arguments that make the JSON body. */
  bodyParams: string[];
  /** The JSON Schema of the tool's arguments. */
  inputSchema: {
    type: "object";
    properties: Record<string, object>;
    required: string[];
    additionalProperties: false;
  };
}

/** Every tool, by name. */
export const TOOLS: Tool[] = [
  {
    "name": "add_external_resource",
    "description": "Add a public GitHub repository as an external resource, by its address, pinned at its current commit, and get it back: its rid, name, description, commit and number of files. Adding one already added gives that one back.",
    "readOnly": false,
    "destructive": false,
    "idempotent": true,
    "operationId": "addExternalResource",
    "method": "POST",
    "path": "/v1/external-resources",
    "pathParams": [],
    "queryParams": [],
    "bodyParams": [
      "url"
    ],
    "inputSchema": {
      "type": "object",
      "properties": {
        "url": {
          "type": "string",
          "description": "The address of a public repository on GitHub: https://github.com/<owner>/<repository>, or the address of a branch, folder or file in it, which pins the repository at the head of that branch."
        }
      },
      "required": [
        "url"
      ],
      "additionalProperties": false
    }
  },
  {
    "name": "create_environment",
    "description": "Make a Python environment for operators to run in: a name, the packages it adds as pip requirements (`nltk==3.9.1`), and what it is based on (Default unless said). Texera builds it; it can be used once its build is ready.",
    "readOnly": false,
    "destructive": false,
    "idempotent": false,
    "operationId": "createEnvironment",
    "method": "POST",
    "path": "/v1/environments",
    "pathParams": [],
    "queryParams": [],
    "bodyParams": [
      "name",
      "description",
      "base",
      "requirements",
      "gpu"
    ],
    "inputSchema": {
      "type": "object",
      "properties": {
        "name": {
          "type": "string",
          "description": "Its name, which no other environment of the caller's has."
        },
        "description": {
          "type": "string"
        },
        "base": {
          "type": "object",
          "description": "What it is based on. Left out, the newest version of Default.",
          "properties": {
            "rid": {
              "type": "integer",
              "description": "The rid of the environment it is based on, which the caller must be able to read."
            },
            "vno": {
              "type": "integer",
              "description": "The number of that environment's version. Left out, its newest."
            }
          },
          "required": [
            "rid"
          ]
        },
        "requirements": {
          "type": "array",
          "items": {
            "type": "string"
          },
          "description": "What it adds, one requirement each, as pip reads them: `nltk==3.9.1`. At most 200."
        },
        "gpu": {
          "type": "boolean",
          "description": "Whether to build it for GPUs as well as for CPUs. Left out, CPUs only."
        }
      },
      "required": [
        "name",
        "requirements"
      ],
      "additionalProperties": false
    }
  },
  {
    "name": "edit_workflow",
    "description": "Change a workflow with one batch: operations to write, new ones and changes to ones it has, each with what it reads, and what to delete. Write everything that belongs together in one call, such as a whole pipeline from the file it loads to its chart. The batch is checked as a whole and made as one change, which everyone who has the workflow open sees at once. A batch with a mistake changes nothing, and the answer names each mistake: fix them and send the whole batch again. Call get_operator_schemas first for the settings of the types you write.\n\nEditing executes nothing. The answer gives each operation as it now stands: its id, the results it makes with their columns, and why it cannot be executed, where it cannot. Name an operation by that id in every later call, never by the name a batch gave it. Fix what the answer says before you execute.\n\nA version of a dataset or of a model is named by its rid and its vno, and is read into a port of the operation. Never write a path into a setting or a parameter.\n\nExamples:\n1. Build a pipeline: {\"rid\": 7, \"operations\": [{\"id\": \"new1\", \"operatorType\": \"CSVFileScan\", \"name\": \"Load fruit sales\", \"reads\": {\"setting:fileName\": [{\"rid\": 12, \"vno\": 3, \"file\": \"sales.csv\"}]}}, {\"id\": \"new2\", \"operatorType\": \"Filter\", \"name\": \"Keep 2024\", \"reads\": {\"input-0\": [{\"result\": \"new1\"}]}, \"settings\": {\"predicates\": [...]}}]}\n2. Change one operation and delete another: {\"rid\": 7, \"operations\": [{\"id\": \"Filter-operator-...\", \"settings\": {\"predicates\": [...]}}], \"delete\": [\"Aggregate-operator-...\"]}\n\nAn operation's results go with it, and so do the reads of them. A resource that an operation read before the batch, and that nothing reads after it, is taken off the workflow.",
    "readOnly": false,
    "destructive": true,
    "idempotent": false,
    "operationId": "editWorkflow",
    "method": "PATCH",
    "path": "/v1/workflows/{rid}/graph",
    "pathParams": [
      "rid"
    ],
    "queryParams": [],
    "bodyParams": [
      "operations",
      "delete"
    ],
    "inputSchema": {
      "type": "object",
      "properties": {
        "rid": {
          "type": "integer",
          "description": "The rid of the workflow."
        },
        "operations": {
          "type": "array",
          "items": {
            "type": "object",
            "properties": {
              "id": {
                "type": "string",
                "description": "An operation the workflow has: its id. A new one: a name for it in this batch that nothing on the workflow has, such as new1. Other operations of the batch read it by that name. The name holds in this batch alone: the answer gives the id that a later batch reads or changes it by."
              },
              "operatorType": {
                "type": "string",
                "description": "The operator type of a new operation, such as CSVFileScan: an entry with one adds an operation. Left out for an operation the workflow has, which keeps its type."
              },
              "name": {
                "type": "string",
                "description": "What the operation does, in at most five words: its name on the canvas. Give one for a new operation."
              },
              "settings": {
                "type": "object",
                "additionalProperties": {},
                "description": "Its settings, as get_operator_schemas describes them. For an operation the workflow has, only those to change: the others stay as they are, and null clears one. Never a path: a version, or a file of one, is read into a port instead."
              },
              "reads": {
                "type": "object",
                "additionalProperties": {
                  "type": "array",
                  "items": {
                    "type": "object",
                    "properties": {
                      "result": {
                        "type": "string",
                        "description": "For a data port: the result to read, by its id. In a batch, also an operation's id or the name the batch gives a new operation, for its first result; and, for another of a new operation's results, that name with the output port, as new1:output-1. A version of a kept result that the workflow has is read the same way, by its id."
                      },
                      "rid": {
                        "type": "integer",
                        "description": "For a setting or a parameter: the rid of the dataset or the model whose version is read. For the code port: the rid of the external resource."
                      },
                      "vno": {
                        "type": "integer",
                        "description": "For a setting or a parameter: which version of the dataset or the model."
                      },
                      "file": {
                        "type": "string",
                        "description": "For a setting that names a file: the file of the version, by its path in it. For the code port: the file of the external resource, such as src/fit.py."
                      },
                      "symbol": {
                        "type": "string",
                        "description": "For the code port: the function or the class in the file whose work the operation does."
                      }
                    },
                    "description": "One thing that an operation reads into a port. Into a data port: a result, by `result` alone. Into a setting or a parameter that takes a version: `rid` and `vno`, and `file` where the port reads one file of it. Into the code port: `rid` and `file` of an external resource, and `symbol` where one function or class is meant."
                  }
                },
                "description": "What it reads, by port, in place of what it read there. An empty list reads nothing there, and a port left out keeps its reads. A data port reads results: {\"input-0\": [{\"result\": \"new1\"}]}. `setting:fileName` reads the file that a scan loads: {\"setting:fileName\": [{\"rid\": 12, \"vno\": 3, \"file\": \"sales.csv\"}]}. `setting:datasetVersionPath` reads a whole version, and so does `parameter:<name>`, a UDF's parameter that takes one: [{\"rid\": 12, \"vno\": 3}]. `code` reads the files of an external resource whose work the operation does: [{\"rid\": 40, \"file\": \"src/fit.py\", \"symbol\": \"fit\"}]. A port reads each thing once."
              }
            },
            "required": [
              "id"
            ],
            "description": "An operation to write in a batch: a new one, or a change to one the workflow has."
          },
          "description": "The operations to write: new ones, and changes to ones the workflow has."
        },
        "delete": {
          "type": "array",
          "items": {
            "type": "string"
          },
          "description": "What to delete, by its id: operations, with their results and the reads of them, and resources, with the reads of them."
        }
      },
      "required": [
        "rid"
      ],
      "additionalProperties": false
    }
  },
  {
    "name": "execute_workflow",
    "description": "Execute a workflow as it stands now on a computing unit, whole or up to one result, and get the execution back: its eid, its state, what each operator did, and, once it has completed, the first rows of the result you named. It waits up to waitSeconds for the execution to end. One whose state is waiting starts once a person approves it in Texera: say so to whoever you work for, and read it again with get_execution. A newer one you ask for takes its place. One that is still initializing or running goes on: read it again too. While an execution of the workflow is under way no second one starts, and the answer is the one under way, which says who started it. A result that an earlier execution of the caller's kept, and that would come out the same, is not computed again: its operator then counts no rows in, and the operators before it count none at all.",
    "readOnly": false,
    "destructive": false,
    "idempotent": false,
    "operationId": "executeWorkflow",
    "method": "POST",
    "path": "/v1/workflows/{rid}/executions",
    "pathParams": [
      "rid"
    ],
    "queryParams": [],
    "bodyParams": [
      "computingUnit",
      "result",
      "waitSeconds"
    ],
    "inputSchema": {
      "type": "object",
      "properties": {
        "rid": {
          "type": "integer",
          "description": "The rid of the workflow."
        },
        "computingUnit": {
          "type": "integer",
          "description": "The rid of the computing unit to execute the workflow on: one that is running and that the caller may use."
        },
        "result": {
          "type": "string",
          "description": "The result to execute up to, by its id on the workflow, or by the id of the operation that makes it, for its first result: that operation is executed with every one it is made from, and no other. Left out, the whole workflow is executed."
        },
        "waitSeconds": {
          "type": "integer",
          "description": "How many seconds to wait for the execution to end before answering, from 0 to 50. Left out, 30."
        }
      },
      "required": [
        "rid",
        "computingUnit"
      ],
      "additionalProperties": false
    }
  },
  {
    "name": "find_user",
    "description": "Find a user by their exact email address, to share a resource with them.",
    "readOnly": true,
    "operationId": "findUser",
    "method": "GET",
    "path": "/v1/users",
    "pathParams": [],
    "queryParams": [
      "email"
    ],
    "bodyParams": [],
    "inputSchema": {
      "type": "object",
      "properties": {
        "email": {
          "type": "string",
          "description": "The user's email address, in full."
        }
      },
      "required": [
        "email"
      ],
      "additionalProperties": false
    }
  },
  {
    "name": "get_conversation_resources",
    "description": "What a chat made and what it read.",
    "readOnly": true,
    "operationId": "getConversationResources",
    "method": "GET",
    "path": "/v1/conversations/{rid}/resources",
    "pathParams": [
      "rid"
    ],
    "queryParams": [],
    "bodyParams": [],
    "inputSchema": {
      "type": "object",
      "properties": {
        "rid": {
          "type": "integer",
          "description": "The rid of the conversation."
        }
      },
      "required": [
        "rid"
      ],
      "additionalProperties": false
    }
  },
  {
    "name": "get_environment_version",
    "description": "Read one version of a Python environment: what it is based on, its Python, the packages it adds, and its builds, with every package each build runs with or why it failed.",
    "readOnly": true,
    "operationId": "getEnvironmentVersion",
    "method": "GET",
    "path": "/v1/environments/{rid}/versions/{vno}",
    "pathParams": [
      "rid",
      "vno"
    ],
    "queryParams": [],
    "bodyParams": [],
    "inputSchema": {
      "type": "object",
      "properties": {
        "rid": {
          "type": "integer",
          "description": "The rid of the resource."
        },
        "vno": {
          "type": "integer",
          "description": "The number of the version."
        }
      },
      "required": [
        "rid",
        "vno"
      ],
      "additionalProperties": false
    }
  },
  {
    "name": "get_execution",
    "description": "Read an execution of a workflow: its state, why it failed, who started it, how many rows each operator took in and put out, and, once it has completed, the first rows of the result it executed up to. With waitSeconds it first waits, up to that long, for an execution that is waiting for approval, initializing or running to end or to be paused. One that a person declined is killed, and its error says who declined it. A paused execution goes on only once someone resumes it in Texera. An operator that counts no rows in may have its result from an earlier execution, which kept it.",
    "readOnly": true,
    "operationId": "getExecution",
    "method": "GET",
    "path": "/v1/workflows/{rid}/executions/{eid}",
    "pathParams": [
      "rid",
      "eid"
    ],
    "queryParams": [
      "waitSeconds"
    ],
    "bodyParams": [],
    "inputSchema": {
      "type": "object",
      "properties": {
        "rid": {
          "type": "integer",
          "description": "The rid of the workflow."
        },
        "eid": {
          "type": "integer",
          "description": "The id of the execution."
        },
        "waitSeconds": {
          "type": "integer",
          "description": "How many seconds to wait for the execution to end or to be paused before answering, from 0 to 50. Left out, it answers at once."
        }
      },
      "required": [
        "rid",
        "eid"
      ],
      "additionalProperties": false
    }
  },
  {
    "name": "get_operator_execution_history",
    "description": "Get how the result an operation made in an execution came to be: the record of the operation, then of each operation whose result it read, run by run, back to the versions of datasets and models it began from. Use it to say where a result comes from, and who asked for and approved each run behind it.",
    "readOnly": true,
    "operationId": "getOperatorExecutionHistory",
    "method": "GET",
    "path": "/v1/workflows/{rid}/executions/{eid}/operators/{operatorId}/history",
    "pathParams": [
      "rid",
      "eid",
      "operatorId"
    ],
    "queryParams": [],
    "bodyParams": [],
    "inputSchema": {
      "type": "object",
      "properties": {
        "rid": {
          "type": "integer",
          "description": "The rid of the workflow."
        },
        "eid": {
          "type": "integer",
          "description": "The id of the execution."
        },
        "operatorId": {
          "type": "string",
          "description": "The operation's id in the workflow."
        }
      },
      "required": [
        "rid",
        "eid",
        "operatorId"
      ],
      "additionalProperties": false
    }
  },
  {
    "name": "get_operator_schemas",
    "description": "Get the settings of one or more operator types: which are required, and each one's type, allowed values and default; and the ports of an operation of the type, each with what it reads. Call it once for all the types you need, before you write operations of types you have not used yet.",
    "readOnly": true,
    "operationId": "getOperatorSchemas",
    "method": "GET",
    "path": "/v1/operator-schemas",
    "pathParams": [],
    "queryParams": [
      "operatorTypes"
    ],
    "bodyParams": [],
    "inputSchema": {
      "type": "object",
      "properties": {
        "operatorTypes": {
          "type": "array",
          "minItems": 1,
          "maxItems": 20,
          "items": {
            "type": "string"
          },
          "description": "The operator types, as list_operator_types names them, such as Aggregate. At most 20."
        }
      },
      "required": [
        "operatorTypes"
      ],
      "additionalProperties": false
    }
  },
  {
    "name": "get_resource",
    "description": "Get one resource by its rid: its kind, name, description and owner, whether it is public, the conversation that made it, and what the caller may do with it.",
    "readOnly": true,
    "operationId": "getResource",
    "method": "GET",
    "path": "/v1/resources/{rid}",
    "pathParams": [
      "rid"
    ],
    "queryParams": [],
    "bodyParams": [],
    "inputSchema": {
      "type": "object",
      "properties": {
        "rid": {
          "type": "integer",
          "description": "The rid of the resource."
        }
      },
      "required": [
        "rid"
      ],
      "additionalProperties": false
    }
  },
  {
    "name": "get_workflow",
    "description": "Get a workflow as it is now, with what people and agents are changing on it: the versions and the external resources it reads, then its operations, each after those it reads from, with its type, its name, its settings, what it reads into each port, the results it makes with their columns, and why it cannot be executed, where it cannot. A result that an execution of yours still has says which execution and how many rows: read them with read_execution_result.",
    "readOnly": true,
    "operationId": "getWorkflowGraph",
    "method": "GET",
    "path": "/v1/workflows/{rid}/graph",
    "pathParams": [
      "rid"
    ],
    "queryParams": [],
    "bodyParams": [],
    "inputSchema": {
      "type": "object",
      "properties": {
        "rid": {
          "type": "integer",
          "description": "The rid of the workflow."
        }
      },
      "required": [
        "rid"
      ],
      "additionalProperties": false
    }
  },
  {
    "name": "list_access",
    "description": "List who can reach a resource: its owner, whether it is public, and each user it is shared with and whether they may read or write.",
    "readOnly": true,
    "operationId": "listAccess",
    "method": "GET",
    "path": "/v1/{kind}/{rid}/access",
    "pathParams": [
      "kind",
      "rid"
    ],
    "queryParams": [],
    "bodyParams": [],
    "inputSchema": {
      "type": "object",
      "properties": {
        "kind": {
          "type": "string",
          "enum": [
            "workflows",
            "datasets",
            "models",
            "computing-units",
            "warehouses",
            "environments",
            "executions",
            "conversations",
            "external-resources",
            "projects",
            "results"
          ],
          "description": "The kind of resource, in the plural, as paths name it: `workflows` for a workflow, `computing-units` for a computing unit."
        },
        "rid": {
          "type": "integer",
          "description": "The rid of the resource."
        }
      },
      "required": [
        "kind",
        "rid"
      ],
      "additionalProperties": false
    }
  },
  {
    "name": "list_environments",
    "description": "List the Python environments the caller can use: the built-in ones (Default, Plotting, Scikit-learn, Hugging Face, Reddit), their own, and the ones shared with them, each with its newest version: the Python, what it adds and whether its build is ready.",
    "readOnly": true,
    "operationId": "listEnvironments",
    "method": "GET",
    "path": "/v1/environments",
    "pathParams": [],
    "queryParams": [
      "q",
      "shared",
      "createdIn",
      "project",
      "limit",
      "cursor"
    ],
    "bodyParams": [],
    "inputSchema": {
      "type": "object",
      "properties": {
        "q": {
          "type": "string",
          "description": "Words to look for in the names and the descriptions."
        },
        "shared": {
          "type": "boolean",
          "description": "True for only what others shared with the caller: what the caller may read and does not own."
        },
        "createdIn": {
          "type": "integer",
          "description": "Only what one conversation made: the rid of that conversation."
        },
        "project": {
          "type": "integer",
          "description": "Only what is in one project: the rid of that project."
        },
        "limit": {
          "type": "integer",
          "description": "The most items to answer with."
        },
        "cursor": {
          "type": "string",
          "description": "Where the page starts: the `nextCursor` of the page before it. Left out for the first page."
        }
      },
      "required": [],
      "additionalProperties": false
    }
  },
  {
    "name": "list_external_resource_files",
    "description": "List the files of an external resource at its commit, each with its path and size. Give a folder's path to list only what is in it.",
    "readOnly": true,
    "operationId": "listExternalResourceFiles",
    "method": "GET",
    "path": "/v1/external-resources/{rid}/files",
    "pathParams": [
      "rid"
    ],
    "queryParams": [
      "prefix"
    ],
    "bodyParams": [],
    "inputSchema": {
      "type": "object",
      "properties": {
        "rid": {
          "type": "integer",
          "description": "The rid of the external resource."
        },
        "prefix": {
          "type": "string",
          "description": "Only the files under this folder, such as `src/`."
        }
      },
      "required": [
        "rid"
      ],
      "additionalProperties": false
    }
  },
  {
    "name": "list_operator_executions",
    "description": "List the executions of an operation of a workflow, newest first, each with what it recorded: the operation as it ran, with its settings and code, what it read and made, whether it was computed or an earlier result was reused, how it ended, where it ran, who asked for the execution, through which agent, and who approved it. Use it to say what an operation did before, or why it failed.",
    "readOnly": true,
    "operationId": "listOperatorExecutions",
    "method": "GET",
    "path": "/v1/workflows/{rid}/operators/{operatorId}/executions",
    "pathParams": [
      "rid",
      "operatorId"
    ],
    "queryParams": [
      "limit",
      "cursor"
    ],
    "bodyParams": [],
    "inputSchema": {
      "type": "object",
      "properties": {
        "rid": {
          "type": "integer",
          "description": "The rid of the workflow."
        },
        "operatorId": {
          "type": "string",
          "description": "The operation's id in the workflow."
        },
        "limit": {
          "type": "integer",
          "description": "The most items to answer with."
        },
        "cursor": {
          "type": "string",
          "description": "Where the page starts: the `nextCursor` of the page before it. Left out for the first page."
        }
      },
      "required": [
        "rid",
        "operatorId"
      ],
      "additionalProperties": false
    }
  },
  {
    "name": "list_operator_types",
    "description": "List every operator type, each with what an operation of the type does. Call it once, before you first choose operator types.",
    "readOnly": true,
    "operationId": "listOperatorTypes",
    "method": "GET",
    "path": "/v1/operator-types",
    "pathParams": [],
    "queryParams": [],
    "bodyParams": [],
    "inputSchema": {
      "type": "object",
      "properties": {},
      "required": [],
      "additionalProperties": false
    }
  },
  {
    "name": "list_versions",
    "description": "List the versions of a workflow, a dataset or a model, newest first, each with its number, when it was made and its name.",
    "readOnly": true,
    "operationId": "listVersions",
    "method": "GET",
    "path": "/v1/{kind}/{rid}/versions",
    "pathParams": [
      "kind",
      "rid"
    ],
    "queryParams": [],
    "bodyParams": [],
    "inputSchema": {
      "type": "object",
      "properties": {
        "kind": {
          "type": "string",
          "enum": [
            "workflows",
            "datasets",
            "models",
            "computing-units",
            "warehouses",
            "environments",
            "executions",
            "conversations",
            "external-resources",
            "projects",
            "results"
          ],
          "description": "The kind of resource, in the plural, as paths name it: `workflows` for a workflow, `computing-units` for a computing unit."
        },
        "rid": {
          "type": "integer",
          "description": "The rid of the resource."
        }
      },
      "required": [
        "kind",
        "rid"
      ],
      "additionalProperties": false
    }
  },
  {
    "name": "read_execution_result",
    "description": "Read rows of a result that an execution kept: its columns, one page of its rows, and how many rows it has in all. An execution keeps the result it executed up to, those that no operator it executed reads, and those the workflow keeps. A chart has no rows to read: it is looked at in Texera, and the answer says why where it could not be drawn.",
    "readOnly": true,
    "operationId": "readExecutionResult",
    "method": "GET",
    "path": "/v1/workflows/{rid}/executions/{eid}/results/{result}",
    "pathParams": [
      "rid",
      "eid",
      "result"
    ],
    "queryParams": [
      "page",
      "limit"
    ],
    "bodyParams": [],
    "inputSchema": {
      "type": "object",
      "properties": {
        "rid": {
          "type": "integer",
          "description": "The rid of the workflow."
        },
        "eid": {
          "type": "integer",
          "description": "The id of the execution."
        },
        "result": {
          "type": "string",
          "description": "The result, by its id on the workflow."
        },
        "page": {
          "type": "integer",
          "description": "Which page of the rows, from 1. Left out, the first."
        },
        "limit": {
          "type": "integer",
          "description": "How many rows a page has, at most 200. Left out, 20."
        }
      },
      "required": [
        "rid",
        "eid",
        "result"
      ],
      "additionalProperties": false
    }
  },
  {
    "name": "read_external_resource_file",
    "description": "Read one file of an external resource at its commit, by its path: its text, or why there is none, as for a binary file.",
    "readOnly": true,
    "operationId": "readExternalResourceFile",
    "method": "GET",
    "path": "/v1/external-resources/{rid}/file",
    "pathParams": [
      "rid"
    ],
    "queryParams": [
      "path"
    ],
    "bodyParams": [],
    "inputSchema": {
      "type": "object",
      "properties": {
        "rid": {
          "type": "integer",
          "description": "The rid of the external resource."
        },
        "path": {
          "type": "string",
          "description": "The file's path from the resource's root, such as `src/analysis.py`."
        }
      },
      "required": [
        "rid",
        "path"
      ],
      "additionalProperties": false
    }
  },
  {
    "name": "search_resources",
    "description": "Search the resources the caller can read, across kinds: workflows, datasets, models, computing units, conversations.",
    "readOnly": true,
    "operationId": "searchResources",
    "method": "GET",
    "path": "/v1/resources",
    "pathParams": [],
    "queryParams": [
      "kind",
      "q",
      "shared",
      "createdIn",
      "project",
      "limit",
      "cursor"
    ],
    "bodyParams": [],
    "inputSchema": {
      "type": "object",
      "properties": {
        "kind": {
          "type": "string",
          "enum": [
            "workflow",
            "dataset",
            "model",
            "computing-unit",
            "warehouse",
            "environment",
            "execution",
            "conversation",
            "external-resource",
            "project",
            "result"
          ],
          "description": "Only resources of one kind."
        },
        "q": {
          "type": "string",
          "description": "Words to look for in the names and the descriptions."
        },
        "shared": {
          "type": "boolean",
          "description": "True for only what others shared with the caller: what the caller may read and does not own."
        },
        "createdIn": {
          "type": "integer",
          "description": "Only what one conversation made: the rid of that conversation."
        },
        "project": {
          "type": "integer",
          "description": "Only what is in one project: the rid of that project."
        },
        "limit": {
          "type": "integer",
          "description": "The most items to answer with."
        },
        "cursor": {
          "type": "string",
          "description": "Where the page starts: the `nextCursor` of the page before it. Left out for the first page."
        }
      },
      "required": [],
      "additionalProperties": false
    }
  },
  {
    "name": "share_resource",
    "description": "Share a resource with a user: give them READ, to read it, or WRITE, to read and change it. Find the user's uid with find_user.",
    "readOnly": false,
    "destructive": false,
    "idempotent": true,
    "operationId": "grantAccess",
    "method": "PUT",
    "path": "/v1/{kind}/{rid}/access/{uid}",
    "pathParams": [
      "kind",
      "rid",
      "uid"
    ],
    "queryParams": [],
    "bodyParams": [
      "privilege"
    ],
    "inputSchema": {
      "type": "object",
      "properties": {
        "kind": {
          "type": "string",
          "enum": [
            "workflows",
            "datasets",
            "models",
            "computing-units",
            "warehouses",
            "environments",
            "executions",
            "conversations",
            "external-resources",
            "projects",
            "results"
          ],
          "description": "The kind of resource, in the plural, as paths name it: `workflows` for a workflow, `computing-units` for a computing unit."
        },
        "rid": {
          "type": "integer",
          "description": "The rid of the resource."
        },
        "uid": {
          "type": "integer",
          "description": "The uid of the user. `find_user` finds it from an email address."
        },
        "privilege": {
          "type": "string",
          "enum": [
            "READ",
            "WRITE"
          ],
          "description": "What a resource's access list gives a user: to read it, or to read and change it."
        }
      },
      "required": [
        "kind",
        "rid",
        "uid",
        "privilege"
      ],
      "additionalProperties": false
    }
  },
  {
    "name": "unshare_resource",
    "description": "Stop sharing a resource with a user: they lose what they were given on it.",
    "readOnly": false,
    "destructive": true,
    "idempotent": true,
    "operationId": "revokeAccess",
    "method": "DELETE",
    "path": "/v1/{kind}/{rid}/access/{uid}",
    "pathParams": [
      "kind",
      "rid",
      "uid"
    ],
    "queryParams": [],
    "bodyParams": [],
    "inputSchema": {
      "type": "object",
      "properties": {
        "kind": {
          "type": "string",
          "enum": [
            "workflows",
            "datasets",
            "models",
            "computing-units",
            "warehouses",
            "environments",
            "executions",
            "conversations",
            "external-resources",
            "projects",
            "results"
          ],
          "description": "The kind of resource, in the plural, as paths name it: `workflows` for a workflow, `computing-units` for a computing unit."
        },
        "rid": {
          "type": "integer",
          "description": "The rid of the resource."
        },
        "uid": {
          "type": "integer",
          "description": "The uid of the user. `find_user` finds it from an email address."
        }
      },
      "required": [
        "kind",
        "rid",
        "uid"
      ],
      "additionalProperties": false
    }
  },
];
