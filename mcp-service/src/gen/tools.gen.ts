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
    "name": "execute_workflow",
    "description": "Execute a workflow as it stands now on a computing unit, and get the execution back: its eid, its state and what each operator did. It waits up to waitSeconds for the execution to end. An execution that is still initializing or running by then goes on: read it again with get_execution. While an execution of the workflow is under way no second one starts, and the answer is the one under way, which says who started it. A result that an earlier execution of the caller's kept, and that would come out the same, is not computed again: its operator then counts no rows in, and the operators before it count none at all.",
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
    "description": "Read an execution of a workflow: its state, why it failed, who started it, and how many rows each operator took in and put out. With waitSeconds it first waits, up to that long, for an execution that is initializing or running to end or to be paused. A paused execution goes on only once someone resumes it in Texera. An operator that counts no rows in may have its result from an earlier execution, which kept it.",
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
            "sessions"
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
            "sessions"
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
    "description": "Read rows of the result an operator kept in an execution: its columns, one page of its rows, and how many rows it has in all. An execution keeps the result of each operator that no other operator reads from, and of each operator that is marked on the canvas to keep its result. A visualization has no rows to read: it is looked at in Texera.",
    "readOnly": true,
    "operationId": "readExecutionResult",
    "method": "GET",
    "path": "/v1/workflows/{rid}/executions/{eid}/operators/{operatorId}/result",
    "pathParams": [
      "rid",
      "eid",
      "operatorId"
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
        "operatorId": {
          "type": "string",
          "description": "The operator's id in the workflow, as an execution names it."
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
        "operatorId"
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
            "session"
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
            "sessions"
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
            "sessions"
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
