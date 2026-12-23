// Generated from the Texera API contract (api/) by @hey-api/openapi-ts. Do not edit.

export type ClientOptions = {
    baseUrl: `${string}://${string}/api` | (string & {});
};

/**
 * A question about the caller's access: do they hold at least this level on this resource?
 */
export type AccessCheck = {
    rid: Rid;
    /**
     * The level asked about.
     */
    level: AccessLevel;
};

/**
 * The answer to an access check.
 */
export type AccessDecision = {
    /**
     * Whether the caller holds at least the level asked about.
     */
    decision: boolean;
    /**
     * The level the caller does hold.
     */
    level: AccessLevel;
};

/**
 * One user a resource is shared with, and what they were given.
 */
export type AccessEntry = {
    user: UserRef;
    privilege: Privilege;
};

/**
 * What a user may do with a resource. Each level includes the ones before it: with READ they read it, with WRITE they also change it and who it is shared with, and with OWN they also delete it.
 */
export type AccessLevel = 'NONE' | 'READ' | 'WRITE' | 'OWN';

/**
 * Who may reach a resource: its owner, everyone if it is public, and the users it is shared with.
 */
export type AccessList = {
    owner: UserRef;
    /**
     * Whether every signed-in user may read the resource.
     */
    isPublic: boolean;
    /**
     * The users the resource is shared with.
     */
    entries: Array<AccessEntry>;
    /**
     * For a conversation: the resources it made, which are shared with everyone the conversation is shared with.
     */
    follows?: Array<ResourceRef>;
    /**
     * For a resource made in a conversation: that conversation, whose people reach the resource too.
     */
    through?: ResourceRef;
    /**
     * For a resource in a project: that project, whose people reach the resource too.
     */
    project?: ResourceRef;
};

/**
 * An external resource to add, by its address.
 */
export type AddExternalResource = {
    /**
     * The address of a public repository on GitHub: https://github.com/<owner>/<repository>, or the address of a branch, folder or file in it, which pins the repository at the head of that branch.
     */
    url: string;
};

/**
 * Whether an agent works on its own. In auto mode it executes a workflow without asking; in manual mode a person approves each execution it asks for before it starts.
 */
export type AgentMode = 'auto' | 'manual';

/**
 * Messages to append to a conversation, in their order.
 */
export type AppendMessages = {
    messages: Array<NewMessage>;
    /**
     * The seq of the last message the caller knows of, 0 for none. When given, the messages are appended only if it is still the conversation's last, and refused otherwise.
     */
    expectedLastSeq?: number;
};

/**
 * A conversation with the agent: a resource with what a chat adds to one.
 */
export type Conversation = Resource & {
    /**
     * The model that answers in the conversation, as the deployment names it.
     */
    modelType: string;
    /**
     * The workflow the conversation is about, once it has one.
     */
    workflow?: ResourceRef;
    /**
     * When its last message was appended. Absent while it holds none.
     */
    lastMessageTime?: string;
    /**
     * How many messages it holds.
     */
    messageCount: number;
};

/**
 * One page of a list.
 */
export type ConversationPage = {
    items: Array<Conversation>;
    /**
     * Where the next page starts, to send back as `cursor`. Absent on the last page.
     */
    nextCursor?: string;
};

/**
 * What a conversation made and what it read.
 */
export type ConversationResources = {
    /**
     * The resources made in the conversation.
     */
    created: Array<Resource>;
    /**
     * The resources the conversation read.
     */
    read: Array<ReadResource>;
};

/**
 * A conversation to start.
 */
export type CreateConversation = {
    /**
     * What to call it. Left out, the service names it.
     */
    name?: string;
    /**
     * The model that answers in the conversation, as the deployment names it.
     */
    modelType: string;
    /**
     * The rid of the workflow the conversation is about, when it starts with one.
     */
    workflow?: Rid;
};

/**
 * An environment to make, with its first version.
 */
export type CreateEnvironment = {
    /**
     * Its name, which no other environment of the caller's has.
     */
    name: string;
    description?: string;
    /**
     * What it is based on. Left out, the newest version of Default.
     */
    base?: EnvironmentBase;
    /**
     * What it adds, one requirement each, as pip reads them: `nltk==3.9.1`. At most 200.
     */
    requirements: Array<string>;
    /**
     * Whether to build it for GPUs as well as for CPUs. Left out, CPUs only.
     */
    gpu?: boolean;
};

/**
 * A new version of an environment. What is left out is what its newest version has, except the base, which moves to the newest version of the same environment.
 */
export type CreateEnvironmentVersion = {
    /**
     * What it is based on. Left out, the newest version of the environment the newest version is based on.
     */
    base?: EnvironmentBase;
    /**
     * What it adds, one requirement each, as pip reads them. Left out or null, what the newest version adds; empty, nothing.
     */
    requirements?: Array<string> | null;
    /**
     * Whether to build it for GPUs as well as for CPUs. Left out, as the newest version is.
     */
    gpu?: boolean;
    /**
     * For a version of Default only: the Python it brings, as uv names it (`3.12`). Left out, the newest version's.
     */
    python?: string;
};

/**
 * A project to make.
 */
export type CreateProject = {
    name: string;
    description?: string;
};

/**
 * An operation as a batch left it, without its settings, which are as the batch wrote them over what they were.
 */
export type EditedOperation = {
    /**
     * Its id on the workflow, which is also its operator's id in an execution.
     */
    id: string;
    /**
     * Its operator type, such as CSVFileScan.
     */
    operatorType: string;
    /**
     * The name it goes by on the canvas.
     */
    name?: string;
    /**
     * What it reads, by port: input-0, input-1 and so on, setting:<key>, parameter:<name>, or code.
     */
    reads: {
        [key: string]: Array<OperationRead>;
    };
    /**
     * The results it makes, one for each of its output ports.
     */
    results: Array<OperationResult>;
    /**
     * True for an operation that executions leave out. Only a person turns that off, on the canvas.
     */
    disabled?: boolean;
    /**
     * Why it cannot be executed as it is, as the canvas says it.
     */
    problem?: string;
    /**
     * The name the batch gave it, for an operation the batch added.
     */
    writtenAs?: string;
};

/**
 * What a batch did, once it is made and saved.
 */
export type EditedWorkflow = {
    workflow: Rid;
    /**
     * The version of the workflow it was saved as.
     */
    version?: Vno;
    /**
     * The operations it wrote, and those that lost what they read as the batch deleted it, each as it now stands.
     */
    operations: Array<EditedOperation>;
    /**
     * The resources taken off the workflow because nothing reads them any more.
     */
    takenOff: Array<WorkflowResource>;
    /**
     * Why the columns and the problems that only compiling finds are missing, where the workflow could not be compiled.
     */
    notCompiled?: string;
};

/**
 * A Python environment: a resource with its newest version.
 */
export type Environment = Resource & {
    /**
     * The key of an environment that comes with Texera: `default`, `plotting`, `scikit-learn`, `hugging-face`, `reddit`. Absent for one a user made. Every signed-in user may read a built-in environment, and only an administrator adds a version to it.
     */
    builtinKey?: string;
    /**
     * Its newest version.
     */
    latest: EnvironmentVersion;
};

/**
 * The version a new environment or version is based on.
 */
export type EnvironmentBase = {
    /**
     * The rid of the environment it is based on, which the caller must be able to read.
     */
    rid: Rid;
    /**
     * The number of that environment's version. Left out, its newest.
     */
    vno?: Vno;
};

/**
 * A version built for one Python runtime, hardware and processor: what a computing unit fetches, once for each machine, and runs read-only.
 */
export type EnvironmentBuild = {
    /**
     * The id of the build.
     */
    bid: number;
    status: EnvironmentBuildStatus;
    hardware: EnvironmentHardware;
    /**
     * The processor it is built for: `x86_64` or `aarch64`.
     */
    arch: string;
    /**
     * Whether it is built for the Python runtime this Texera runs. A build for an earlier one is kept for the executions that ran in it.
     */
    current: boolean;
    /**
     * Why it failed, in the builder's words, for a build that failed.
     */
    error?: string;
    /**
     * The exact Python it runs, for a build that is ready: `3.12.11`.
     */
    pythonFull?: string;
    /**
     * Every package it runs with, exactly, those of the versions under it included, for a build that is ready: `nltk==3.9.1`.
     */
    packages?: Array<string>;
    /**
     * The size of its archive, in bytes, for a build that is ready.
     */
    archiveBytes?: number;
    /**
     * When it was asked for.
     */
    createdAt: string;
    /**
     * When it was ready or failed.
     */
    finishedAt?: string;
};

/**
 * How far a build has come.
 */
export type EnvironmentBuildStatus = 'PENDING' | 'BUILDING' | 'READY' | 'FAILED';

/**
 * What a build runs on: CPUs only, or GPUs with CUDA.
 */
export type EnvironmentHardware = 'CPU' | 'GPU';

/**
 * One page of a list.
 */
export type EnvironmentPage = {
    items: Array<Environment>;
    /**
     * Where the next page starts, to send back as `cursor`. Absent on the last page.
     */
    nextCursor?: string;
};

/**
 * A version of an environment: what it adds to the version it is based on. It never changes: a change is a new version.
 */
export type EnvironmentVersion = {
    /**
     * The rid of the environment.
     */
    rid: Rid;
    vno: Vno;
    /**
     * When the version was made.
     */
    creationTime: string;
    /**
     * Who made the version, where that is recorded.
     */
    createdBy?: UserRef;
    /**
     * The version this one is based on, whose packages come with it, and an operator that needs it runs in this one too. Absent for a version of Default, which is based on none.
     */
    base?: EnvironmentVersionRef;
    /**
     * The Python it runs, as uv names it: the one a version of Default brings, which every version based on it runs.
     */
    python: string;
    /**
     * What the version adds, one requirement each, as pip reads them: `nltk==3.9.1`.
     */
    requirements: Array<string>;
    /**
     * Whether it is built for GPUs as well as for CPUs.
     */
    gpu: boolean;
    /**
     * Its builds, for each Python runtime, hardware and processor it was built for, the current runtime's first.
     */
    builds: Array<EnvironmentBuild>;
};

/**
 * The versions of an environment, newest first.
 */
export type EnvironmentVersionPage = {
    items: Array<EnvironmentVersion>;
};

/**
 * An environment version by its environment and its number: enough to show it and to link to it.
 */
export type EnvironmentVersionRef = {
    /**
     * The rid of the environment.
     */
    rid: Rid;
    /**
     * The name of the environment.
     */
    name: string;
    vno: Vno;
    /**
     * The key of the environment, when it comes with Texera: `default`, `plotting`.
     */
    builtinKey?: string;
};

/**
 * What a request that failed is answered with, whatever its status.
 */
export type Error = {
    /**
     * A short, stable word for what went wrong, for code to read, such as `not_found`.
     */
    code: string;
    /**
     * What went wrong, for a person to read.
     */
    message: string;
};

/**
 * What executing a workflow asks for.
 */
export type ExecuteWorkflow = {
    /**
     * The rid of the computing unit to execute the workflow on: one that is running and that the caller may use.
     */
    computingUnit: Rid;
    /**
     * The result to execute up to, by its id on the workflow, or by the id of the operation that makes it, for its first result: that operation is executed with every one it is made from, and no other. Left out, the whole workflow is executed.
     */
    result?: string;
    /**
     * How many seconds to wait for the execution to end before answering, from 0 to 50. Left out, 30.
     */
    waitSeconds?: number;
};

/**
 * An execution of a workflow, as it stands when it is read.
 */
export type Execution = {
    eid: number;
    /**
     * The workflow it executes.
     */
    workflow: Rid;
    state: ExecutionState;
    /**
     * Why it failed or was killed, where there is a reason to give.
     */
    error?: string;
    startedAt: string;
    /**
     * When it ended; absent while it is under way.
     */
    endedAt?: string;
    /**
     * Who started it, by name: the person who asked for it, or the person the agent asked for it for.
     */
    startedBy?: string;
    /**
     * The agent that asked for it, by name. Absent for a person's own.
     */
    agent?: string;
    /**
     * The computing unit it is executed on.
     */
    computingUnit?: Rid;
    /**
     * The result it executes up to, by its id on the workflow. Absent for an execution of the whole workflow.
     */
    target?: string;
    /**
     * What each operator did so far, for the operators that have started. Where the workflow cannot be executed as it is, the operators that are wrong, each with what is wrong with it.
     */
    operators: Array<ExecutionOperator>;
    /**
     * The first rows of the result it executed up to, once it has completed, for a caller who may read them.
     */
    result?: ExecutionResult;
};

/**
 * What the Python of an operation ran in: a version of an environment, and the build made of it.
 */
export type ExecutionEnvironment = {
    /**
     * The environment, while it is there.
     */
    environment?: Rid;
    /**
     * What the environment was called when the execution was created.
     */
    name: string;
    vno: Vno;
    /**
     * The Python the build runs, such as 3.12.11, while the build is kept.
     */
    python?: string;
    /**
     * Whether the build was made for GPUs, while it is kept.
     */
    gpu?: boolean;
};

/**
 * The chat message an execution answers: the agent asked for the execution in a chat, for the person who sent the message.
 */
export type ExecutionMessage = {
    /**
     * The chat.
     */
    conversation: Rid;
    /**
     * The message's place in the chat, starting at 1.
     */
    seq: number;
    /**
     * The message itself, for a caller who may read the chat.
     */
    message?: Message;
};

/**
 * How an execution passes rows on: as they come, or once each region is done.
 */
export type ExecutionMode = 'PIPELINED' | 'MATERIALIZED';

/**
 * What one operator did in an execution, as it was last recorded.
 */
export type ExecutionOperator = {
    /**
     * The operator's id in the workflow.
     */
    operatorId: string;
    /**
     * The operator's name on the canvas.
     */
    name: string;
    state: ExecutionState;
    /**
     * How many rows it has taken in. None where its result was taken from an earlier execution, which kept it, and not computed again.
     */
    inputRows: number;
    /**
     * How many rows it has put out. None where it was not computed, because the result of an operator after it was taken from an earlier execution.
     */
    outputRows: number;
    /**
     * What it failed with, of Python code the whole traceback; or, where the workflow cannot be executed as it is because of the operator, what is wrong with it.
     */
    error?: string;
    /**
     * What it warned of while it was executed, such as rows of a file it could not read.
     */
    warnings?: Array<string>;
};

/**
 * Rows of a result that an execution kept.
 */
export type ExecutionResult = {
    /**
     * The result, by its id on the workflow.
     */
    result: string;
    /**
     * Its columns. None for a chart.
     */
    columns: Array<ResultColumn>;
    /**
     * How many rows the whole result has. None for a chart.
     */
    totalRows: number;
    /**
     * True for a chart: it has no rows to read, and is looked at in Texera.
     */
    chart?: boolean;
    /**
     * Why a chart could not be drawn, in its own words, such as a column it needs that was not named. An operator whose chart could not be drawn still completes.
     */
    notDrawn?: string;
    /**
     * The rows, each with its values by the columns' names. A long value is cut to a preview. None for a chart.
     */
    rows: Array<{
        [key: string]: unknown;
    }>;
};

/**
 * How an execution, or an operator in it, stands. An execution that an agent asked for in manual mode is waiting until a person approves it. It is under way while initializing, running or paused, and it has ended once completed, failed or killed, which is what stopping it or declining it does.
 */
export type ExecutionState = 'waiting' | 'initializing' | 'running' | 'paused' | 'completed' | 'failed' | 'killed';

/**
 * A file of an external resource at its revision.
 */
export type ExternalFile = {
    /**
     * The file's path from the resource's root, such as `src/analysis.py`.
     */
    path: string;
    /**
     * Its size, in bytes.
     */
    size: number;
};

/**
 * One file of an external resource at its revision.
 */
export type ExternalFileContent = {
    path: string;
    /**
     * The revision it was read at: the resource's.
     */
    revision: string;
    /**
     * Its size, in bytes.
     */
    size: number;
    /**
     * Its text: absent when it is not text, or longer than can be read at once.
     */
    text?: string;
    /**
     * Why there is no text, when there is none.
     */
    withheld?: string;
};

/**
 * The files of an external resource at its revision, in the order of their paths.
 */
export type ExternalFileList = {
    items: Array<ExternalFile>;
    /**
     * Whether the provider gave fewer files than the resource holds, as for a very large repository.
     */
    truncated: boolean;
};

/**
 * Where an external resource is kept.
 */
export type ExternalProvider = 'github';

/**
 * Something kept outside Texera that Texera refers to, pinned at one revision: for now a repository on GitHub. Its name and description are the provider's when it is added.
 */
export type ExternalResource = Resource & {
    provider: ExternalProvider;
    /**
     * Its address, as a person opens it: https://github.com/<owner>/<repository>.
     */
    url: string;
    /**
     * The revision it is pinned at: a commit, for a repository. Whatever Texera reads of it is read at this revision.
     */
    revision: string;
    /**
     * The branch or tag whose head the revision was when it was added.
     */
    ref?: string;
    /**
     * How many files it holds at its revision.
     */
    fileCount: number;
};

/**
 * An external resource on a workflow, at one revision: a repository whose code operations were made from.
 */
export type ExternalResourceNode = {
    /**
     * Its id on the workflow.
     */
    id: string;
    /**
     * The external resource.
     */
    rid: Rid;
    /**
     * Its name when it was put on the workflow.
     */
    name: string;
    /**
     * The commit it is read at.
     */
    revision: string;
    position: Point;
};

/**
 * One page of a list.
 */
export type ExternalResourcePage = {
    items: Array<ExternalResource>;
    /**
     * Where the next page starts, to send back as `cursor`. Absent on the last page.
     */
    nextCursor?: string;
};

/**
 * What to give a user on a resource.
 */
export type GrantAccess = {
    privilege: Privilege;
};

/**
 * A kind as a path names it: its plural.
 */
export type KindPlural = 'workflows' | 'datasets' | 'models' | 'computing-units' | 'warehouses' | 'environments' | 'executions' | 'conversations' | 'external-resources' | 'projects' | 'results';

/**
 * The lineage of a resource: what it came from and what came of it, version by version.
 */
export type Lineage = {
    /**
     * The resource whose lineage it is.
     */
    rid: Rid;
    resources: Array<LineageResource>;
    /**
     * The newest first, at most three of each workflow version.
     */
    executions: Array<LineageExecution>;
    results: Array<LineageResult>;
    edges: Array<LineageEdge>;
};

/**
 * An arrow from a source into a workflow version that reads it or was made from it, with the operators it joins.
 */
export type LineageEdge = {
    from: LineageEnd;
    to: LineageEnd;
    relation: LineageRelation;
    /**
     * An execution of the workflow version executed one of the operators, or reused its result; false while the version only names the source.
     */
    executed: boolean;
    /**
     * The operators it joins, each with what it names of the source, in the order the version has them: an operator made from two functions of a file is here twice, once with each.
     */
    parts: Array<LineagePart>;
};

/**
 * A version of a resource, by its rid and its number; no number for a resource without versions.
 */
export type LineageEnd = {
    rid: Rid;
    vno?: Vno;
};

/**
 * An execution of a workflow version on the graph.
 */
export type LineageExecution = {
    eid: number;
    /**
     * The workflow it executed.
     */
    workflow: Rid;
    /**
     * The version of the workflow it executed.
     */
    vno: Vno;
    name: string;
    outcome: LineageOutcome;
    startedAt: string;
    /**
     * When it ended; absent while it is running.
     */
    endedAt?: string;
    /**
     * Who started it, by name: whoever asked for it, or the person the agent asked for it for.
     */
    startedBy?: string;
    /**
     * The agent that asked for it, by name. Absent for a person's own.
     */
    agent?: string;
    /**
     * Who approved it, by name, where an agent asked for it in manual mode. None for a person's own execution, which needs no approval, nor for one that an agent asked for in auto mode.
     */
    approvedBy?: string;
    /**
     * How many of the results on the graph it kept.
     */
    kept: number;
    /**
     * How many of those it reused from an earlier execution instead of computing them.
     */
    reused: number;
    /**
     * The computing unit it executed on, when the caller may see it.
     */
    unit?: LineageUnit;
};

/**
 * How an execution stands.
 */
export type LineageOutcome = 'running' | 'completed' | 'failed' | 'killed';

/**
 * An operator of a workflow version that an arrow joins: one that reads the source, or was made from it.
 */
export type LineagePart = {
    operatorId: string;
    /**
     * The operator's name, as the version has it, or its type.
     */
    operatorName: string;
    /**
     * The file of the source it names: a file of a dataset or model version, or a file of a repository. Absent where it names a version as a whole.
     */
    file?: string;
    /**
     * For a repository: the function the operator was made from.
     */
    symbol?: string;
    /**
     * An execution of the version executed this operator, or reused its result.
     */
    executed: boolean;
};

/**
 * What an arrow says of the workflow version it goes into.
 */
export type LineageRelation = 'reads' | 'madeFrom';

/**
 * A resource on a lineage graph, with the versions of it that took part, the newest first.
 */
export type LineageResource = {
    rid: Rid;
    kind: ResourceKind;
    /**
     * Its name. Absent for a resource the caller may not read, which stands unnamed where a version the caller may read names it.
     */
    name?: string;
    /**
     * Whether the caller may read it.
     */
    readable: boolean;
    /**
     * The versions of it that took part, the newest first. None for a resource without versions, such as a repository, which is pinned at its revision.
     */
    versions: Array<LineageVersion>;
    /**
     * For a repository: the revision it is pinned at.
     */
    revision?: string;
};

/**
 * A result an execution kept: what one output port of an operator gave.
 */
export type LineageResult = {
    /**
     * The execution that kept it.
     */
    eid: number;
    operatorId: string;
    /**
     * The operator's name, as the version that was executed has it, or its type.
     */
    operatorName: string;
    /**
     * The output port it came out of, counting from 0.
     */
    port: number;
    /**
     * How many rows it has, once it is complete.
     */
    rows?: number;
    /**
     * The execution it was reused from, when it was not computed in this one.
     */
    reusedFrom?: number;
};

/**
 * The computing unit an execution executed on, with its size as the unit was made.
 */
export type LineageUnit = {
    cuid: number;
    name: string;
    /**
     * The CPU of its main node, as Kubernetes counts it, such as `2`.
     */
    cpu?: string;
    /**
     * The memory of its main node, as Kubernetes counts it, such as `2Gi`.
     */
    memory?: string;
    /**
     * The GPUs of its main node.
     */
    gpu?: number;
};

/**
 * A version of a resource on a lineage graph.
 */
export type LineageVersion = {
    vno: Vno;
    /**
     * The version's own id, by which its resource's page shows it: a dataset's, a model's or a kept result's version id, or a workflow's version id.
     */
    id: number;
    /**
     * The name the version was given, where it has one, as a dataset's or a model's version has.
     */
    name?: string;
    /**
     * When the version was made.
     */
    creationTime: string;
    /**
     * Who made it, by name, where the version records it.
     */
    createdBy?: string;
    /**
     * For a workflow version: how many executions of it there are. The graph has the newest of them.
     */
    executions?: number;
};

/**
 * One message of a conversation.
 */
export type Message = {
    /**
     * The message's place in its conversation, starting at 1.
     */
    seq: number;
    role: MessageRole;
    /**
     * The content, in the AI SDK's own shape for a message of its role (text, or a list of parts), stored as it is.
     */
    content: unknown;
    /**
     * The user who sent the message, for one a person sent.
     */
    sender?: UserRef;
    /**
     * When the message was appended.
     */
    creationTime: string;
    /**
     * What is kept beside the content, such as what the model's answer used.
     */
    meta?: {
        [key: string]: unknown;
    };
};

/**
 * Messages of a conversation, in their order.
 */
export type MessagePage = {
    items: Array<Message>;
    /**
     * The seq of the conversation's last message, 0 while it holds none: a reader who has it has read them all.
     */
    lastSeq: number;
};

/**
 * Who a message is from, as the AI SDK names the roles.
 */
export type MessageRole = 'system' | 'user' | 'assistant' | 'tool';

/**
 * The project to put a resource into.
 */
export type MoveToProject = {
    /**
     * The rid of the project.
     */
    project: Rid;
};

/**
 * A message to append.
 */
export type NewMessage = {
    role: MessageRole;
    /**
     * The content, in the AI SDK's own shape for a message of its role, stored as it is.
     */
    content: unknown;
    /**
     * What to keep beside the content.
     */
    meta?: {
        [key: string]: unknown;
    };
};

/**
 * A note on a workflow: a thread of comments, at its place.
 */
export type Note = {
    /**
     * Its id on the workflow.
     */
    id: string;
    comments: Array<NoteComment>;
    position: Point;
};

/**
 * A comment in a note.
 */
export type NoteComment = {
    content: string;
    creationTime: string;
    creatorName: string;
    creatorID: Uid;
};

/**
 * An operation: an operator, with its settings and its code, which makes results from what it reads.
 */
export type OperationNode = {
    /**
     * Its id on the workflow, which is also its operator's id in an execution.
     */
    id: string;
    operatorType: string;
    operatorVersion: string;
    /**
     * The name it goes by on the workflow. Left out, its operator type's name.
     */
    name?: string;
    /**
     * The values of its operator type's settings, as the type's schema describes them. A setting that is a port takes its value from the read into that port instead.
     */
    settings: {
        [key: string]: unknown;
    };
    /**
     * Its input data ports, which read results, in their order.
     */
    inputPorts: Array<Port>;
    /**
     * Its output ports, in their order: each makes one result.
     */
    outputPorts: Array<Port>;
    /**
     * Whether executions leave it out. It stays on the workflow, and so do its results.
     */
    disabled?: boolean;
    position: Point;
};

/**
 * One thing that an operation reads into a port. Into a data port: a result, by `result` alone. Into a setting or a parameter that takes a version: `rid` and `vno`, and `file` where the port reads one file of it. Into the code port: `rid` and `file` of an external resource, and `symbol` where one function or class is meant.
 */
export type OperationRead = {
    /**
     * For a data port: the result to read, by its id. In a batch, also an operation's id or the name the batch gives a new operation, for its first result; and, for another of a new operation's results, that name with the output port, as new1:output-1. A version of a kept result that the workflow has is read the same way, by its id.
     */
    result?: string;
    /**
     * For a setting or a parameter: the rid of the dataset or the model whose version is read. For the code port: the rid of the external resource.
     */
    rid?: Rid;
    /**
     * For a setting or a parameter: which version of the dataset or the model.
     */
    vno?: Vno;
    /**
     * For a setting that names a file: the file of the version, by its path in it. For the code port: the file of the external resource, such as src/fit.py.
     */
    file?: string;
    /**
     * For the code port: the function or the class in the file whose work the operation does.
     */
    symbol?: string;
};

/**
 * A result an operation makes.
 */
export type OperationResult = {
    /**
     * Its id on the workflow, by which it is read and executed up to.
     */
    id: string;
    /**
     * Whether the workflow keeps it: each execution that computes it anew adds a version of it.
     */
    kept: boolean;
    /**
     * Its columns, where the workflow compiles as far as it.
     */
    columns?: Array<ResultColumn>;
    /**
     * The newest execution of the caller's that has this result as the workflow would make it now: its rows are read with that execution's id. Absent where there is none, as after a change to what it is made from.
     */
    execution?: number;
    /**
     * How many rows it has in that execution.
     */
    rows?: number;
};

/**
 * What an execution recorded of one operation of a workflow: the operation as it ran, whether the execution computed it or reused a result kept before, how it ended, what it read and made, where it ran, and who asked for the execution and who approved it.
 */
export type OperatorExecution = {
    /**
     * The workflow.
     */
    workflow: Rid;
    eid: number;
    /**
     * The operation's id in the workflow.
     */
    operatorId: string;
    /**
     * The version of the workflow the execution ran, which has the operation as it ran.
     */
    vno: Vno;
    /**
     * The operation's operator type, as it ran.
     */
    operatorType: string;
    operatorVersion: string;
    /**
     * The name the operation went by, where it was given one.
     */
    name?: string;
    /**
     * The values of its settings as it ran, its code among them for an operation whose code is written in Texera.
     */
    settings: {
        [key: string]: unknown;
    };
    /**
     * Whether the execution read the result an earlier one kept of the operation instead of computing it.
     */
    reused: boolean;
    /**
     * How the operation ended: completed, failed or killed. Absent while the execution is under way, and where how it ended could not be read.
     */
    outcome?: ExecutionState;
    /**
     * What the operation failed with, where it failed.
     */
    error?: string;
    /**
     * When the execution was created.
     */
    startedAt: string;
    /**
     * When the execution ended; absent while it is under way.
     */
    endedAt?: string;
    /**
     * Who asked for the execution: a person in Texera, or the person the agent asked for it for.
     */
    askedBy?: UserRef;
    /**
     * The agent that asked for the execution, by name. Absent for a person's own.
     */
    agent?: string;
    /**
     * The chat message the execution answers, where the agent asked for it in a chat.
     */
    askedIn?: ExecutionMessage;
    /**
     * Who approved the execution, where the agent asked for it and someone was asked.
     */
    approvedBy?: UserRef;
    /**
     * The computing unit it was executed on, when the caller may see it.
     */
    computingUnit?: ResourceRef;
    /**
     * What its Python ran in, for an operation that runs Python.
     */
    environment?: ExecutionEnvironment;
    /**
     * What it read, in the order of the version's reads.
     */
    reads: Array<OperatorRead>;
    /**
     * What each of its output ports gave, in the order of the ports.
     */
    outputs: Array<OperatorOutput>;
};

/**
 * The history of what an operation made in an execution, from its own record back to what it began from.
 */
export type OperatorExecutionHistory = {
    items: Array<OperatorExecution>;
};

/**
 * One page of a list.
 */
export type OperatorExecutionPage = {
    items: Array<OperatorExecution>;
    /**
     * Where the next page starts, to send back as `cursor`. Absent on the last page.
     */
    nextCursor?: string;
};

/**
 * An operation of a workflow in one execution.
 */
export type OperatorExecutionRef = {
    /**
     * The workflow.
     */
    workflow: Rid;
    eid: number;
    /**
     * The operation's id in the workflow.
     */
    operatorId: string;
};

/**
 * What one output port of an operation gave in an execution.
 */
export type OperatorOutput = {
    /**
     * The result, by its id in the version.
     */
    node: string;
    /**
     * The output port, counting from 0.
     */
    port: number;
    /**
     * How many rows it has, once it is complete.
     */
    rows?: number;
    /**
     * The earlier execution whose kept result this one reused, where it did not compute it.
     */
    reusedFrom?: number;
    /**
     * The version of the kept result it became, where the workflow keeps the result and this execution computed it anew.
     */
    version?: Version;
};

/**
 * What an operation read in an execution: a read of the version of the workflow that ran.
 */
export type OperatorRead = {
    /**
     * The port it is read into: a data port by its id (input-0), setting:<key>, parameter:<name> or code.
     */
    port: string;
    /**
     * What is read, by its id in the version: a version of a dataset or a model, an external resource, a result the workflow makes, or a version of a result a workflow keeps.
     */
    node: string;
    /**
     * The resource read, for all but a result the workflow makes.
     */
    rid?: Rid;
    kind?: ResourceKind;
    /**
     * The resource's name, for one the caller may read.
     */
    name?: string;
    /**
     * Which version of it, for a dataset, a model or a result a workflow keeps.
     */
    vno?: Vno;
    /**
     * The file read: of a version, where the setting names a file; of an external resource, the file the code was made from.
     */
    file?: string;
    /**
     * For code made from an external resource: the function or the class in the file.
     */
    symbol?: string;
    /**
     * For an external resource: the commit its code was read at.
     */
    revision?: string;
    /**
     * For a result the workflow makes: the operation that makes it, by its id.
     */
    operation?: string;
    /**
     * What made the rows read. Of a result the workflow makes: the operation that makes it, in this execution or in the earlier one whose kept result this one reused. Of a version of a result a workflow keeps: the operation of the execution that made the version, while that execution is there.
     */
    madeBy?: OperatorExecutionRef;
};

/**
 * A type an operation can have.
 */
export type OperatorType = {
    /**
     * The type, as an operation names it.
     */
    operatorType: string;
    /**
     * What a person calls it.
     */
    name: string;
    /**
     * What an operation of the type does.
     */
    description: string;
};

/**
 * Every operator type, by name.
 */
export type OperatorTypeList = {
    items: Array<OperatorType>;
};

/**
 * The settings and the ports of an operator type.
 */
export type OperatorTypeSchema = {
    /**
     * The type, as an operation names it.
     */
    operatorType: string;
    /**
     * What an operation of the type does.
     */
    description: string;
    /**
     * Its settings by their keys, each with its JSON schema: its type, its allowed values and its default. A setting that a version is read into is among the ports instead.
     */
    settings: {
        [key: string]: unknown;
    };
    /**
     * The keys of the settings it cannot do without.
     */
    required: Array<string>;
    /**
     * The ports that reads go into, each with what it reads.
     */
    ports: {
        [key: string]: string;
    };
};

/**
 * The settings and the ports of the operator types that were asked for.
 */
export type OperatorTypeSchemaList = {
    items: Array<OperatorTypeSchema>;
};

/**
 * A place on a workflow's canvas.
 */
export type Point = {
    x: number;
    y: number;
};

/**
 * One data port of an operation, as its operator type describes it.
 */
export type Port = {
    /**
     * Its side and its place on that side: input-0, output-1.
     */
    portID: string;
    /**
     * What the operator type calls it.
     */
    displayName?: string;
    /**
     * Whether an input port reads one result at most.
     */
    disallowMultiInputs?: boolean;
    /**
     * Whether the port was added to an operation whose operator type allows more.
     */
    isDynamicPort?: boolean;
};

/**
 * What a resource's access list gives a user: to read it, or to read and change it.
 */
export type Privilege = 'READ' | 'WRITE';

/**
 * A resource that one input port of an operation reads: a "reads" edge.
 */
export type Read = {
    /**
     * Its id on the workflow.
     */
    id: string;
    /**
     * What is read: a version, an external resource, a result or a version of a result, by its id on the workflow.
     */
    resource: string;
    /**
     * The operation that reads it, by its id.
     */
    operation: string;
    /**
     * The port it is read into. A data port, by its id (input-0), reads results and versions of results. The other ports stand for a setting, and each takes one resource: setting:<key> is a setting that names a file or a version, such as a scan's file, and parameter:<name> a parameter of a UDF that takes a version. The code port, code, takes one read of an external resource for each file the operation's code was made from.
     */
    port: string;
    /**
     * The file that is read: of a version, where the setting names a file; of an external resource, the file the code was made from.
     */
    file?: string;
    /**
     * Of the file the code was made from, the function or the class it was made from.
     */
    symbol?: string;
};

/**
 * A resource that a conversation read.
 */
export type ReadResource = {
    resource: Resource;
    /**
     * The version it read, where it read one.
     */
    vno?: Vno;
};

/**
 * A resource that a conversation read, to record.
 */
export type RecordRead = {
    rid: Rid;
    /**
     * The version it read, where it read one.
     */
    vno?: Vno;
};

/**
 * A resource of any kind, with what every kind has in common, as the caller sees it.
 */
export type Resource = {
    rid: Rid;
    kind: ResourceKind;
    name: string;
    description?: string;
    /**
     * When the resource was made.
     */
    creationTime: string;
    /**
     * The user who made the resource, where that is recorded.
     */
    createdBy?: UserRef;
    /**
     * The user who owns the resource.
     */
    owner: UserRef;
    /**
     * Whether every signed-in user may read the resource.
     */
    isPublic: boolean;
    /**
     * The conversation that made the resource, for a resource made in one.
     */
    createdIn?: ResourceRef;
    /**
     * The project the resource is in, for a resource in one.
     */
    project?: ResourceRef;
    /**
     * The caller's own level on the resource.
     */
    accessLevel: AccessLevel;
    /**
     * The conversation or the project that gives the caller their level, when it comes through one: the resource was made in that conversation, or is in that project, which is shared with the caller.
     */
    sharedThrough?: ResourceRef;
};

/**
 * The kinds of resource. A resource says its kind in the singular; a path names it in the plural (KindPlural).
 */
export type ResourceKind = 'workflow' | 'dataset' | 'model' | 'computing-unit' | 'warehouse' | 'environment' | 'execution' | 'conversation' | 'external-resource' | 'project' | 'result';

/**
 * One page of a list.
 */
export type ResourcePage = {
    items: Array<Resource>;
    /**
     * Where the next page starts, to send back as `cursor`. Absent on the last page.
     */
    nextCursor?: string;
};

/**
 * A resource by its rid, with its kind and its name: enough to show it and to link to it.
 */
export type ResourceRef = {
    rid: Rid;
    kind: ResourceKind;
    name: string;
};

/**
 * A column of a result.
 */
export type ResultColumn = {
    name: string;
    /**
     * The type of its values, such as string, integer or double.
     */
    type: string;
};

/**
 * What one output port of an operation makes. Each output port of each operation makes one result, which comes and goes with the operation: the operation and the port are its one "makes" edge.
 */
export type ResultNode = {
    /**
     * Its id on the workflow.
     */
    id: string;
    /**
     * The operation that makes it, by its id.
     */
    operation: string;
    /**
     * The output port that makes it, by the port's id.
     */
    port: string;
    /**
     * Whether the workflow keeps it: each execution that computes it anew adds a version of it, which stays, to be looked at or read by another workflow.
     */
    kept: boolean;
    position: Point;
};

/**
 * A version of a result another workflow keeps, or this one, on a workflow. It names the version by its ids; the compiler reads the table the version holds, and a data port reads it as it reads a result made on the workflow.
 */
export type ResultVersionNode = {
    /**
     * Its id on the workflow.
     */
    id: string;
    /**
     * The result.
     */
    rid: Rid;
    /**
     * The version's number among the result's versions.
     */
    vno: Vno;
    position: Point;
};

/**
 * The id of a resource. One sequence numbers the resources of every kind, so a rid names one resource whatever its kind.
 */
export type Rid = number;

/**
 * The id of a user.
 */
export type Uid = number;

/**
 * What of a conversation to change. A field that is left out stays as it is.
 */
export type UpdateConversation = {
    name?: string;
    description?: string;
    /**
     * Whether every signed-in user may read the conversation.
     */
    isPublic?: boolean;
    /**
     * The rid of the workflow the conversation is about.
     */
    workflow?: Rid;
};

/**
 * What of a resource to change. A field that is left out stays as it is.
 */
export type UpdateResource = {
    name?: string;
    description?: string;
    /**
     * Whether every signed-in user may read the resource.
     */
    isPublic?: boolean;
};

/**
 * A user, as much as another user may see of them.
 */
export type UserRef = {
    uid: Uid;
    /**
     * The name the user goes by.
     */
    name: string;
    email?: string;
};

/**
 * A version of a resource: a state of it that was kept, read again by its number.
 */
export type Version = {
    rid: Rid;
    vno: Vno;
    /**
     * When the version was made.
     */
    creationTime: string;
    /**
     * The name the version was given, where it has one.
     */
    name?: string;
};

/**
 * A version of a dataset or of a model on a workflow. It names the version by its ids, which a rename leaves as they are; the compiler finds the path its operators name it with. A read of it names the file it reads.
 */
export type VersionNode = {
    /**
     * Its id on the workflow.
     */
    id: string;
    /**
     * The dataset or the model.
     */
    rid: Rid;
    /**
     * The version's number among the resource's versions.
     */
    vno: Vno;
    position: Point;
};

/**
 * The versions of a resource, newest first.
 */
export type VersionPage = {
    items: Array<Version>;
};

/**
 * The number of a version within its resource, starting at 1.
 */
export type Vno = number;

/**
 * A workflow's content: its resources, its operations, what each operation reads, its notes and its settings. Each id is unique in the content.
 */
export type WorkflowContent = {
    versions: Array<VersionNode>;
    externalResources: Array<ExternalResourceNode>;
    results: Array<ResultNode>;
    resultVersions: Array<ResultVersionNode>;
    operations: Array<OperationNode>;
    reads: Array<Read>;
    notes: Array<Note>;
    settings: WorkflowSettings;
};

/**
 * A change to a workflow, as one batch.
 */
export type WorkflowEdit = {
    /**
     * The operations to write: new ones, and changes to ones the workflow has.
     */
    operations?: Array<WrittenOperation>;
    /**
     * What to delete, by its id: operations, with their results and the reads of them, and resources, with the reads of them.
     */
    delete?: Array<string>;
};

/**
 * A workflow as it is being edited: the resources on it, and its operations, each after those it reads from.
 */
export type WorkflowGraph = {
    workflow: Rid;
    resources: Array<WorkflowResource>;
    operations: Array<WorkflowOperation>;
    /**
     * Why the columns and the problems that only compiling finds are missing, where the workflow could not be compiled.
     */
    notCompiled?: string;
};

/**
 * An operation of a workflow: an operator with its settings, what it reads, and the results it makes.
 */
export type WorkflowOperation = {
    /**
     * Its id on the workflow, which is also its operator's id in an execution.
     */
    id: string;
    /**
     * Its operator type, such as CSVFileScan.
     */
    operatorType: string;
    /**
     * The name it goes by on the canvas.
     */
    name?: string;
    /**
     * The values of its settings. A setting that a version is read into is not among them: the read is.
     */
    settings: {
        [key: string]: unknown;
    };
    /**
     * What it reads, by port: input-0, input-1 and so on, setting:<key>, parameter:<name>, or code.
     */
    reads: {
        [key: string]: Array<OperationRead>;
    };
    /**
     * The results it makes, one for each of its output ports.
     */
    results: Array<OperationResult>;
    /**
     * True for an operation that executions leave out. Only a person turns that off, on the canvas.
     */
    disabled?: boolean;
    /**
     * Why it cannot be executed as it is, as the canvas says it.
     */
    problem?: string;
};

/**
 * A resource on a workflow, which operations read. The results the workflow makes are with the operations that make them.
 */
export type WorkflowResource = {
    /**
     * Its id on the workflow.
     */
    id: string;
    kind: WorkflowResourceKind;
    /**
     * The rid of the dataset, the model, the result or the external resource.
     */
    rid: Rid;
    /**
     * Which version of it. An external resource has none.
     */
    vno?: Vno;
    /**
     * An external resource's name.
     */
    name?: string;
    /**
     * The commit an external resource is read at.
     */
    revision?: string;
};

/**
 * What a resource on a workflow is: a version of a dataset or a model, a version of a result that a workflow keeps, or an external resource at one commit.
 */
export type WorkflowResourceKind = 'version' | 'result-version' | 'external-resource';

/**
 * How a workflow is executed.
 */
export type WorkflowSettings = {
    /**
     * How many rows go from one operator to the next at once.
     */
    dataTransferBatchSize: number;
    /**
     * Left out, the site's default.
     */
    executionMode?: ExecutionMode;
};

/**
 * An operation to write in a batch: a new one, or a change to one the workflow has.
 */
export type WrittenOperation = {
    /**
     * An operation the workflow has: its id. A new one: a name for it in this batch that nothing on the workflow has, such as new1. Other operations of the batch read it by that name. The name holds in this batch alone: the answer gives the id that a later batch reads or changes it by.
     */
    id: string;
    /**
     * The operator type of a new operation, such as CSVFileScan: an entry with one adds an operation. Left out for an operation the workflow has, which keeps its type.
     */
    operatorType?: string;
    /**
     * What the operation does, in at most five words: its name on the canvas. Give one for a new operation.
     */
    name?: string;
    /**
     * Its settings, as get_operator_schemas describes them. For an operation the workflow has, only those to change: the others stay as they are, and null clears one. Never a path: a version, or a file of one, is read into a port instead.
     */
    settings?: {
        [key: string]: unknown;
    };
    /**
     * What it reads, by port, in place of what it read there. An empty list reads nothing there, and a port left out keeps its reads. A data port reads results: {"input-0": [{"result": "new1"}]}. `setting:fileName` reads the file that a scan loads: {"setting:fileName": [{"rid": 12, "vno": 3, "file": "sales.csv"}]}. `setting:datasetVersionPath` reads a whole version, and so does `parameter:<name>`, a UDF's parameter that takes one: [{"rid": 12, "vno": 3}]. `code` reads the files of an external resource whose work the operation does: [{"rid": 40, "file": "src/fit.py", "symbol": "fit"}]. A port reads each thing once.
     */
    reads?: {
        [key: string]: Array<OperationRead>;
    };
};

/**
 * The name of the agent, as people see it among those at work on a workflow and beside what it did.
 */
export type AgentContextAgent = string;

/**
 * The mode the agent works in. Left out, manual.
 */
export type AgentContextAgentMode = AgentMode;

/**
 * The message of the conversation that the agent answers, by its place in the conversation, starting at 1.
 */
export type AgentContextMessage = number;

/**
 * The rid of the conversation the request is made for, when it is made for one: a resource the request creates is recorded as made in that conversation, and one it reads as read by it.
 */
export type ConversationContext = Rid;

/**
 * The rid of the conversation.
 */
export type ConversationPath = Rid;

/**
 * The id of the execution.
 */
export type ExecutionPathEid = number;

/**
 * The rid of the workflow.
 */
export type ExecutionPathRid = Rid;

/**
 * The rid of the external resource.
 */
export type ExternalResourcePath = Rid;

/**
 * The kind of resource, in the plural, as paths name it: `workflows` for a workflow, `computing-units` for a computing unit.
 */
export type KindPath = KindPlural;

/**
 * The rid of the resource.
 */
export type LineagePath = Rid;

/**
 * The operation's id in the workflow.
 */
export type OperatorPathOperatorId = string;

/**
 * The rid of the workflow.
 */
export type OperatorPathRid = Rid;

/**
 * Where the page starts: the `nextCursor` of the page before it. Left out for the first page.
 */
export type PagingCursor = string;

/**
 * The most items to answer with.
 */
export type PagingLimit = number;

/**
 * The rid of the project a resource the request creates goes into, which the caller must be able to write in. Left out, it goes into the project of the conversation the request is made for, if that is in one, and otherwise into none.
 */
export type ProjectContext = Rid;

/**
 * Only what one conversation made: the rid of that conversation.
 */
export type ResourceFilterCreatedIn = Rid;

/**
 * Only what is in one project: the rid of that project.
 */
export type ResourceFilterProject = Rid;

/**
 * Words to look for in the names and the descriptions.
 */
export type ResourceFilterQ = string;

/**
 * True for only what others shared with the caller: what the caller may read and does not own.
 */
export type ResourceFilterShared = boolean;

/**
 * The rid of the resource.
 */
export type ResourcePathRid = Rid;

/**
 * The rid of the resource.
 */
export type RidPath = Rid;

/**
 * The uid of the user. `find_user` finds it from an email address.
 */
export type UserPath = Uid;

/**
 * The number of the version.
 */
export type VnoPath = Vno;

export type EvaluateAccessData = {
    body: AccessCheck;
    path?: never;
    query?: never;
    url: '/v1/access/evaluation';
};

export type EvaluateAccessErrors = {
    /**
     * An unexpected error response.
     */
    default: Error;
};

export type EvaluateAccessError = EvaluateAccessErrors[keyof EvaluateAccessErrors];

export type EvaluateAccessResponses = {
    /**
     * The request has succeeded.
     */
    200: AccessDecision;
};

export type EvaluateAccessResponse = EvaluateAccessResponses[keyof EvaluateAccessResponses];

export type ListConversationsData = {
    body?: never;
    path?: never;
    query?: {
        /**
         * Only the conversations about one workflow: the rid of that workflow.
         */
        workflow?: Rid;
        /**
         * Only the conversations in one project: the rid of that project.
         */
        project?: Rid;
        /**
         * The most items to answer with.
         */
        limit?: number;
        /**
         * Where the page starts: the `nextCursor` of the page before it. Left out for the first page.
         */
        cursor?: string;
    };
    url: '/v1/conversations';
};

export type ListConversationsErrors = {
    /**
     * An unexpected error response.
     */
    default: Error;
};

export type ListConversationsError = ListConversationsErrors[keyof ListConversationsErrors];

export type ListConversationsResponses = {
    /**
     * The request has succeeded.
     */
    200: ConversationPage;
};

export type ListConversationsResponse = ListConversationsResponses[keyof ListConversationsResponses];

export type CreateConversationData = {
    body: CreateConversation;
    headers?: {
        /**
         * The rid of the conversation the request is made for, when it is made for one: a resource the request creates is recorded as made in that conversation, and one it reads as read by it.
         */
        'Texera-Conversation'?: Rid;
        /**
         * The rid of the project a resource the request creates goes into, which the caller must be able to write in. Left out, it goes into the project of the conversation the request is made for, if that is in one, and otherwise into none.
         */
        'Texera-Project'?: Rid;
    };
    path?: never;
    query?: never;
    url: '/v1/conversations';
};

export type CreateConversationErrors = {
    /**
     * An unexpected error response.
     */
    default: Error;
};

export type CreateConversationError = CreateConversationErrors[keyof CreateConversationErrors];

export type CreateConversationResponses = {
    /**
     * The request has succeeded.
     */
    200: Conversation;
};

export type CreateConversationResponse = CreateConversationResponses[keyof CreateConversationResponses];

export type DeleteConversationData = {
    body?: never;
    path: {
        /**
         * The rid of the conversation.
         */
        rid: Rid;
    };
    query?: never;
    url: '/v1/conversations/{rid}';
};

export type DeleteConversationErrors = {
    /**
     * An unexpected error response.
     */
    default: Error;
};

export type DeleteConversationError = DeleteConversationErrors[keyof DeleteConversationErrors];

export type DeleteConversationResponses = {
    /**
     * There is no content to send for this request, but the headers may be useful.
     */
    204: void;
};

export type DeleteConversationResponse = DeleteConversationResponses[keyof DeleteConversationResponses];

export type GetConversationData = {
    body?: never;
    path: {
        /**
         * The rid of the conversation.
         */
        rid: Rid;
    };
    query?: never;
    url: '/v1/conversations/{rid}';
};

export type GetConversationErrors = {
    /**
     * An unexpected error response.
     */
    default: Error;
};

export type GetConversationError = GetConversationErrors[keyof GetConversationErrors];

export type GetConversationResponses = {
    /**
     * The request has succeeded.
     */
    200: Conversation;
};

export type GetConversationResponse = GetConversationResponses[keyof GetConversationResponses];

export type UpdateConversationData = {
    body: UpdateConversation;
    path: {
        /**
         * The rid of the conversation.
         */
        rid: Rid;
    };
    query?: never;
    url: '/v1/conversations/{rid}';
};

export type UpdateConversationErrors = {
    /**
     * An unexpected error response.
     */
    default: Error;
};

export type UpdateConversationError = UpdateConversationErrors[keyof UpdateConversationErrors];

export type UpdateConversationResponses = {
    /**
     * The request has succeeded.
     */
    200: Conversation;
};

export type UpdateConversationResponse = UpdateConversationResponses[keyof UpdateConversationResponses];

export type ListMessagesData = {
    body?: never;
    path: {
        /**
         * The rid of the conversation.
         */
        rid: Rid;
    };
    query?: {
        /**
         * Only the messages after this seq. Left out for all of them.
         */
        after?: number;
        /**
         * The most messages to answer with.
         */
        limit?: number;
    };
    url: '/v1/conversations/{rid}/messages';
};

export type ListMessagesErrors = {
    /**
     * An unexpected error response.
     */
    default: Error;
};

export type ListMessagesError = ListMessagesErrors[keyof ListMessagesErrors];

export type ListMessagesResponses = {
    /**
     * The request has succeeded.
     */
    200: MessagePage;
};

export type ListMessagesResponse = ListMessagesResponses[keyof ListMessagesResponses];

export type AppendMessagesData = {
    body: AppendMessages;
    path: {
        /**
         * The rid of the conversation.
         */
        rid: Rid;
    };
    query?: never;
    url: '/v1/conversations/{rid}/messages';
};

export type AppendMessagesErrors = {
    /**
     * An unexpected error response.
     */
    default: Error;
};

export type AppendMessagesError = AppendMessagesErrors[keyof AppendMessagesErrors];

export type AppendMessagesResponses = {
    /**
     * The request has succeeded.
     */
    200: MessagePage;
};

export type AppendMessagesResponse = AppendMessagesResponses[keyof AppendMessagesResponses];

export type RecordReadData = {
    body: RecordRead;
    path: {
        /**
         * The rid of the conversation.
         */
        rid: Rid;
    };
    query?: never;
    url: '/v1/conversations/{rid}/reads';
};

export type RecordReadErrors = {
    /**
     * An unexpected error response.
     */
    default: Error;
};

export type RecordReadError = RecordReadErrors[keyof RecordReadErrors];

export type RecordReadResponses = {
    /**
     * There is no content to send for this request, but the headers may be useful.
     */
    204: void;
};

export type RecordReadResponse = RecordReadResponses[keyof RecordReadResponses];

export type GetConversationResourcesData = {
    body?: never;
    path: {
        /**
         * The rid of the conversation.
         */
        rid: Rid;
    };
    query?: never;
    url: '/v1/conversations/{rid}/resources';
};

export type GetConversationResourcesErrors = {
    /**
     * An unexpected error response.
     */
    default: Error;
};

export type GetConversationResourcesError = GetConversationResourcesErrors[keyof GetConversationResourcesErrors];

export type GetConversationResourcesResponses = {
    /**
     * The request has succeeded.
     */
    200: ConversationResources;
};

export type GetConversationResourcesResponse = GetConversationResourcesResponses[keyof GetConversationResourcesResponses];

export type ListEnvironmentsData = {
    body?: never;
    headers?: {
        /**
         * The rid of the conversation the request is made for, when it is made for one: a resource the request creates is recorded as made in that conversation, and one it reads as read by it.
         */
        'Texera-Conversation'?: Rid;
    };
    path?: never;
    query?: {
        /**
         * Words to look for in the names and the descriptions.
         */
        q?: string;
        /**
         * True for only what others shared with the caller: what the caller may read and does not own.
         */
        shared?: boolean;
        /**
         * Only what one conversation made: the rid of that conversation.
         */
        createdIn?: Rid;
        /**
         * Only what is in one project: the rid of that project.
         */
        project?: Rid;
        /**
         * The most items to answer with.
         */
        limit?: number;
        /**
         * Where the page starts: the `nextCursor` of the page before it. Left out for the first page.
         */
        cursor?: string;
    };
    url: '/v1/environments';
};

export type ListEnvironmentsErrors = {
    /**
     * An unexpected error response.
     */
    default: Error;
};

export type ListEnvironmentsError = ListEnvironmentsErrors[keyof ListEnvironmentsErrors];

export type ListEnvironmentsResponses = {
    /**
     * The request has succeeded.
     */
    200: EnvironmentPage;
};

export type ListEnvironmentsResponse = ListEnvironmentsResponses[keyof ListEnvironmentsResponses];

export type CreateEnvironmentData = {
    body: CreateEnvironment;
    headers?: {
        /**
         * The rid of the project a resource the request creates goes into, which the caller must be able to write in. Left out, it goes into the project of the conversation the request is made for, if that is in one, and otherwise into none.
         */
        'Texera-Project'?: Rid;
        /**
         * The rid of the conversation the request is made for, when it is made for one: a resource the request creates is recorded as made in that conversation, and one it reads as read by it.
         */
        'Texera-Conversation'?: Rid;
    };
    path?: never;
    query?: never;
    url: '/v1/environments';
};

export type CreateEnvironmentErrors = {
    /**
     * An unexpected error response.
     */
    default: Error;
};

export type CreateEnvironmentError = CreateEnvironmentErrors[keyof CreateEnvironmentErrors];

export type CreateEnvironmentResponses = {
    /**
     * The request has succeeded.
     */
    200: Environment;
};

export type CreateEnvironmentResponse = CreateEnvironmentResponses[keyof CreateEnvironmentResponses];

export type DeleteEnvironmentData = {
    body?: never;
    path: {
        /**
         * The rid of the resource.
         */
        rid: Rid;
    };
    query?: never;
    url: '/v1/environments/{rid}';
};

export type DeleteEnvironmentErrors = {
    /**
     * An unexpected error response.
     */
    default: Error;
};

export type DeleteEnvironmentError = DeleteEnvironmentErrors[keyof DeleteEnvironmentErrors];

export type DeleteEnvironmentResponses = {
    /**
     * There is no content to send for this request, but the headers may be useful.
     */
    204: void;
};

export type DeleteEnvironmentResponse = DeleteEnvironmentResponses[keyof DeleteEnvironmentResponses];

export type GetEnvironmentData = {
    body?: never;
    headers?: {
        /**
         * The rid of the conversation the request is made for, when it is made for one: a resource the request creates is recorded as made in that conversation, and one it reads as read by it.
         */
        'Texera-Conversation'?: Rid;
    };
    path: {
        /**
         * The rid of the resource.
         */
        rid: Rid;
    };
    query?: never;
    url: '/v1/environments/{rid}';
};

export type GetEnvironmentErrors = {
    /**
     * An unexpected error response.
     */
    default: Error;
};

export type GetEnvironmentError = GetEnvironmentErrors[keyof GetEnvironmentErrors];

export type GetEnvironmentResponses = {
    /**
     * The request has succeeded.
     */
    200: Environment;
};

export type GetEnvironmentResponse = GetEnvironmentResponses[keyof GetEnvironmentResponses];

export type UpdateEnvironmentData = {
    body: UpdateResource;
    path: {
        /**
         * The rid of the resource.
         */
        rid: Rid;
    };
    query?: never;
    url: '/v1/environments/{rid}';
};

export type UpdateEnvironmentErrors = {
    /**
     * An unexpected error response.
     */
    default: Error;
};

export type UpdateEnvironmentError = UpdateEnvironmentErrors[keyof UpdateEnvironmentErrors];

export type UpdateEnvironmentResponses = {
    /**
     * The request has succeeded.
     */
    200: Environment;
};

export type UpdateEnvironmentResponse = UpdateEnvironmentResponses[keyof UpdateEnvironmentResponses];

export type RemoveEnvironmentFromProjectData = {
    body?: never;
    path: {
        /**
         * The rid of the resource.
         */
        rid: Rid;
    };
    query?: never;
    url: '/v1/environments/{rid}/project';
};

export type RemoveEnvironmentFromProjectErrors = {
    /**
     * An unexpected error response.
     */
    default: Error;
};

export type RemoveEnvironmentFromProjectError = RemoveEnvironmentFromProjectErrors[keyof RemoveEnvironmentFromProjectErrors];

export type RemoveEnvironmentFromProjectResponses = {
    /**
     * The request has succeeded.
     */
    200: Environment;
};

export type RemoveEnvironmentFromProjectResponse = RemoveEnvironmentFromProjectResponses[keyof RemoveEnvironmentFromProjectResponses];

export type MoveEnvironmentToProjectData = {
    body: MoveToProject;
    path: {
        /**
         * The rid of the resource.
         */
        rid: Rid;
    };
    query?: never;
    url: '/v1/environments/{rid}/project';
};

export type MoveEnvironmentToProjectErrors = {
    /**
     * An unexpected error response.
     */
    default: Error;
};

export type MoveEnvironmentToProjectError = MoveEnvironmentToProjectErrors[keyof MoveEnvironmentToProjectErrors];

export type MoveEnvironmentToProjectResponses = {
    /**
     * The request has succeeded.
     */
    200: Environment;
};

export type MoveEnvironmentToProjectResponse = MoveEnvironmentToProjectResponses[keyof MoveEnvironmentToProjectResponses];

export type ListEnvironmentVersionsData = {
    body?: never;
    headers?: {
        /**
         * The rid of the conversation the request is made for, when it is made for one: a resource the request creates is recorded as made in that conversation, and one it reads as read by it.
         */
        'Texera-Conversation'?: Rid;
    };
    path: {
        /**
         * The rid of the resource.
         */
        rid: Rid;
    };
    query?: never;
    url: '/v1/environments/{rid}/versions';
};

export type ListEnvironmentVersionsErrors = {
    /**
     * An unexpected error response.
     */
    default: Error;
};

export type ListEnvironmentVersionsError = ListEnvironmentVersionsErrors[keyof ListEnvironmentVersionsErrors];

export type ListEnvironmentVersionsResponses = {
    /**
     * The request has succeeded.
     */
    200: EnvironmentVersionPage;
};

export type ListEnvironmentVersionsResponse = ListEnvironmentVersionsResponses[keyof ListEnvironmentVersionsResponses];

export type CreateEnvironmentVersionData = {
    body: CreateEnvironmentVersion;
    path: {
        /**
         * The rid of the resource.
         */
        rid: Rid;
    };
    query?: never;
    url: '/v1/environments/{rid}/versions';
};

export type CreateEnvironmentVersionErrors = {
    /**
     * An unexpected error response.
     */
    default: Error;
};

export type CreateEnvironmentVersionError = CreateEnvironmentVersionErrors[keyof CreateEnvironmentVersionErrors];

export type CreateEnvironmentVersionResponses = {
    /**
     * The request has succeeded.
     */
    200: EnvironmentVersion;
};

export type CreateEnvironmentVersionResponse = CreateEnvironmentVersionResponses[keyof CreateEnvironmentVersionResponses];

export type GetEnvironmentVersionData = {
    body?: never;
    headers?: {
        /**
         * The rid of the conversation the request is made for, when it is made for one: a resource the request creates is recorded as made in that conversation, and one it reads as read by it.
         */
        'Texera-Conversation'?: Rid;
    };
    path: {
        /**
         * The rid of the resource.
         */
        rid: Rid;
        /**
         * The number of the version.
         */
        vno: Vno;
    };
    query?: never;
    url: '/v1/environments/{rid}/versions/{vno}';
};

export type GetEnvironmentVersionErrors = {
    /**
     * An unexpected error response.
     */
    default: Error;
};

export type GetEnvironmentVersionError = GetEnvironmentVersionErrors[keyof GetEnvironmentVersionErrors];

export type GetEnvironmentVersionResponses = {
    /**
     * The request has succeeded.
     */
    200: EnvironmentVersion;
};

export type GetEnvironmentVersionResponse = GetEnvironmentVersionResponses[keyof GetEnvironmentVersionResponses];

export type ListExternalResourcesData = {
    body?: never;
    headers?: {
        /**
         * The rid of the conversation the request is made for, when it is made for one: a resource the request creates is recorded as made in that conversation, and one it reads as read by it.
         */
        'Texera-Conversation'?: Rid;
    };
    path?: never;
    query?: {
        /**
         * Words to look for in the names and the descriptions.
         */
        q?: string;
        /**
         * True for only what others shared with the caller: what the caller may read and does not own.
         */
        shared?: boolean;
        /**
         * Only what one conversation made: the rid of that conversation.
         */
        createdIn?: Rid;
        /**
         * Only what is in one project: the rid of that project.
         */
        project?: Rid;
        /**
         * The most items to answer with.
         */
        limit?: number;
        /**
         * Where the page starts: the `nextCursor` of the page before it. Left out for the first page.
         */
        cursor?: string;
    };
    url: '/v1/external-resources';
};

export type ListExternalResourcesErrors = {
    /**
     * An unexpected error response.
     */
    default: Error;
};

export type ListExternalResourcesError = ListExternalResourcesErrors[keyof ListExternalResourcesErrors];

export type ListExternalResourcesResponses = {
    /**
     * The request has succeeded.
     */
    200: ExternalResourcePage;
};

export type ListExternalResourcesResponse = ListExternalResourcesResponses[keyof ListExternalResourcesResponses];

export type AddExternalResourceData = {
    body: AddExternalResource;
    headers?: {
        /**
         * The rid of the conversation the request is made for, when it is made for one: a resource the request creates is recorded as made in that conversation, and one it reads as read by it.
         */
        'Texera-Conversation'?: Rid;
        /**
         * The rid of the project a resource the request creates goes into, which the caller must be able to write in. Left out, it goes into the project of the conversation the request is made for, if that is in one, and otherwise into none.
         */
        'Texera-Project'?: Rid;
    };
    path?: never;
    query?: never;
    url: '/v1/external-resources';
};

export type AddExternalResourceErrors = {
    /**
     * An unexpected error response.
     */
    default: Error;
};

export type AddExternalResourceError = AddExternalResourceErrors[keyof AddExternalResourceErrors];

export type AddExternalResourceResponses = {
    /**
     * The request has succeeded.
     */
    200: ExternalResource;
};

export type AddExternalResourceResponse = AddExternalResourceResponses[keyof AddExternalResourceResponses];

export type DeleteExternalResourceData = {
    body?: never;
    path: {
        /**
         * The rid of the external resource.
         */
        rid: Rid;
    };
    query?: never;
    url: '/v1/external-resources/{rid}';
};

export type DeleteExternalResourceErrors = {
    /**
     * An unexpected error response.
     */
    default: Error;
};

export type DeleteExternalResourceError = DeleteExternalResourceErrors[keyof DeleteExternalResourceErrors];

export type DeleteExternalResourceResponses = {
    /**
     * There is no content to send for this request, but the headers may be useful.
     */
    204: void;
};

export type DeleteExternalResourceResponse = DeleteExternalResourceResponses[keyof DeleteExternalResourceResponses];

export type GetExternalResourceData = {
    body?: never;
    headers?: {
        /**
         * The rid of the conversation the request is made for, when it is made for one: a resource the request creates is recorded as made in that conversation, and one it reads as read by it.
         */
        'Texera-Conversation'?: Rid;
    };
    path: {
        /**
         * The rid of the external resource.
         */
        rid: Rid;
    };
    query?: never;
    url: '/v1/external-resources/{rid}';
};

export type GetExternalResourceErrors = {
    /**
     * An unexpected error response.
     */
    default: Error;
};

export type GetExternalResourceError = GetExternalResourceErrors[keyof GetExternalResourceErrors];

export type GetExternalResourceResponses = {
    /**
     * The request has succeeded.
     */
    200: ExternalResource;
};

export type GetExternalResourceResponse = GetExternalResourceResponses[keyof GetExternalResourceResponses];

export type UpdateExternalResourceData = {
    body: UpdateResource;
    path: {
        /**
         * The rid of the external resource.
         */
        rid: Rid;
    };
    query?: never;
    url: '/v1/external-resources/{rid}';
};

export type UpdateExternalResourceErrors = {
    /**
     * An unexpected error response.
     */
    default: Error;
};

export type UpdateExternalResourceError = UpdateExternalResourceErrors[keyof UpdateExternalResourceErrors];

export type UpdateExternalResourceResponses = {
    /**
     * The request has succeeded.
     */
    200: ExternalResource;
};

export type UpdateExternalResourceResponse = UpdateExternalResourceResponses[keyof UpdateExternalResourceResponses];

export type ReadExternalResourceFileData = {
    body?: never;
    headers?: {
        /**
         * The rid of the conversation the request is made for, when it is made for one: a resource the request creates is recorded as made in that conversation, and one it reads as read by it.
         */
        'Texera-Conversation'?: Rid;
    };
    path: {
        /**
         * The rid of the external resource.
         */
        rid: Rid;
    };
    query: {
        /**
         * The file's path from the resource's root, such as `src/analysis.py`.
         */
        path: string;
    };
    url: '/v1/external-resources/{rid}/file';
};

export type ReadExternalResourceFileErrors = {
    /**
     * An unexpected error response.
     */
    default: Error;
};

export type ReadExternalResourceFileError = ReadExternalResourceFileErrors[keyof ReadExternalResourceFileErrors];

export type ReadExternalResourceFileResponses = {
    /**
     * The request has succeeded.
     */
    200: ExternalFileContent;
};

export type ReadExternalResourceFileResponse = ReadExternalResourceFileResponses[keyof ReadExternalResourceFileResponses];

export type ListExternalResourceFilesData = {
    body?: never;
    headers?: {
        /**
         * The rid of the conversation the request is made for, when it is made for one: a resource the request creates is recorded as made in that conversation, and one it reads as read by it.
         */
        'Texera-Conversation'?: Rid;
    };
    path: {
        /**
         * The rid of the external resource.
         */
        rid: Rid;
    };
    query?: {
        /**
         * Only the files under this folder, such as `src/`.
         */
        prefix?: string;
    };
    url: '/v1/external-resources/{rid}/files';
};

export type ListExternalResourceFilesErrors = {
    /**
     * An unexpected error response.
     */
    default: Error;
};

export type ListExternalResourceFilesError = ListExternalResourceFilesErrors[keyof ListExternalResourceFilesErrors];

export type ListExternalResourceFilesResponses = {
    /**
     * The request has succeeded.
     */
    200: ExternalFileList;
};

export type ListExternalResourceFilesResponse = ListExternalResourceFilesResponses[keyof ListExternalResourceFilesResponses];

export type GetOperatorSchemasData = {
    body?: never;
    path?: never;
    query: {
        /**
         * The operator types, as list_operator_types names them, such as Aggregate. At most 20.
         */
        operatorTypes: Array<string>;
    };
    url: '/v1/operator-schemas';
};

export type GetOperatorSchemasErrors = {
    /**
     * An unexpected error response.
     */
    default: Error;
};

export type GetOperatorSchemasError = GetOperatorSchemasErrors[keyof GetOperatorSchemasErrors];

export type GetOperatorSchemasResponses = {
    /**
     * The request has succeeded.
     */
    200: OperatorTypeSchemaList;
};

export type GetOperatorSchemasResponse = GetOperatorSchemasResponses[keyof GetOperatorSchemasResponses];

export type ListOperatorTypesData = {
    body?: never;
    path?: never;
    query?: never;
    url: '/v1/operator-types';
};

export type ListOperatorTypesErrors = {
    /**
     * An unexpected error response.
     */
    default: Error;
};

export type ListOperatorTypesError = ListOperatorTypesErrors[keyof ListOperatorTypesErrors];

export type ListOperatorTypesResponses = {
    /**
     * The request has succeeded.
     */
    200: OperatorTypeList;
};

export type ListOperatorTypesResponse = ListOperatorTypesResponses[keyof ListOperatorTypesResponses];

export type ListProjectsData = {
    body?: never;
    path?: never;
    query?: {
        /**
         * Words to look for in the names and the descriptions.
         */
        q?: string;
        /**
         * True for only the projects others shared with the caller.
         */
        shared?: boolean;
        /**
         * The most items to answer with.
         */
        limit?: number;
        /**
         * Where the page starts: the `nextCursor` of the page before it. Left out for the first page.
         */
        cursor?: string;
    };
    url: '/v1/projects';
};

export type ListProjectsErrors = {
    /**
     * An unexpected error response.
     */
    default: Error;
};

export type ListProjectsError = ListProjectsErrors[keyof ListProjectsErrors];

export type ListProjectsResponses = {
    /**
     * The request has succeeded.
     */
    200: ResourcePage;
};

export type ListProjectsResponse = ListProjectsResponses[keyof ListProjectsResponses];

export type CreateProjectData = {
    body: CreateProject;
    path?: never;
    query?: never;
    url: '/v1/projects';
};

export type CreateProjectErrors = {
    /**
     * An unexpected error response.
     */
    default: Error;
};

export type CreateProjectError = CreateProjectErrors[keyof CreateProjectErrors];

export type CreateProjectResponses = {
    /**
     * The request has succeeded.
     */
    200: Resource;
};

export type CreateProjectResponse = CreateProjectResponses[keyof CreateProjectResponses];

export type SearchResourcesData = {
    body?: never;
    headers?: {
        /**
         * The rid of the conversation the request is made for, when it is made for one: a resource the request creates is recorded as made in that conversation, and one it reads as read by it.
         */
        'Texera-Conversation'?: Rid;
    };
    path?: never;
    query?: {
        /**
         * Only resources of one kind.
         */
        kind?: ResourceKind;
        /**
         * Words to look for in the names and the descriptions.
         */
        q?: string;
        /**
         * True for only what others shared with the caller: what the caller may read and does not own.
         */
        shared?: boolean;
        /**
         * Only what one conversation made: the rid of that conversation.
         */
        createdIn?: Rid;
        /**
         * Only what is in one project: the rid of that project.
         */
        project?: Rid;
        /**
         * The most items to answer with.
         */
        limit?: number;
        /**
         * Where the page starts: the `nextCursor` of the page before it. Left out for the first page.
         */
        cursor?: string;
    };
    url: '/v1/resources';
};

export type SearchResourcesErrors = {
    /**
     * An unexpected error response.
     */
    default: Error;
};

export type SearchResourcesError = SearchResourcesErrors[keyof SearchResourcesErrors];

export type SearchResourcesResponses = {
    /**
     * The request has succeeded.
     */
    200: ResourcePage;
};

export type SearchResourcesResponse = SearchResourcesResponses[keyof SearchResourcesResponses];

export type GetResourceData = {
    body?: never;
    headers?: {
        /**
         * The rid of the conversation the request is made for, when it is made for one: a resource the request creates is recorded as made in that conversation, and one it reads as read by it.
         */
        'Texera-Conversation'?: Rid;
    };
    path: {
        /**
         * The rid of the resource.
         */
        rid: Rid;
    };
    query?: never;
    url: '/v1/resources/{rid}';
};

export type GetResourceErrors = {
    /**
     * An unexpected error response.
     */
    default: Error;
};

export type GetResourceError = GetResourceErrors[keyof GetResourceErrors];

export type GetResourceResponses = {
    /**
     * The request has succeeded.
     */
    200: Resource;
};

export type GetResourceResponse = GetResourceResponses[keyof GetResourceResponses];

export type GetLineageData = {
    body?: never;
    path: {
        /**
         * The rid of the resource.
         */
        rid: Rid;
    };
    query?: never;
    url: '/v1/resources/{rid}/lineage';
};

export type GetLineageErrors = {
    /**
     * An unexpected error response.
     */
    default: Error;
};

export type GetLineageError = GetLineageErrors[keyof GetLineageErrors];

export type GetLineageResponses = {
    /**
     * The request has succeeded.
     */
    200: Lineage;
};

export type GetLineageResponse = GetLineageResponses[keyof GetLineageResponses];

export type FindUserData = {
    body?: never;
    path?: never;
    query: {
        /**
         * The user's email address, in full.
         */
        email: string;
    };
    url: '/v1/users';
};

export type FindUserErrors = {
    /**
     * An unexpected error response.
     */
    default: Error;
};

export type FindUserError = FindUserErrors[keyof FindUserErrors];

export type FindUserResponses = {
    /**
     * The request has succeeded.
     */
    200: UserRef;
};

export type FindUserResponse = FindUserResponses[keyof FindUserResponses];

export type GetCurrentUserData = {
    body?: never;
    path?: never;
    query?: never;
    url: '/v1/users/me';
};

export type GetCurrentUserErrors = {
    /**
     * An unexpected error response.
     */
    default: Error;
};

export type GetCurrentUserError = GetCurrentUserErrors[keyof GetCurrentUserErrors];

export type GetCurrentUserResponses = {
    /**
     * The request has succeeded.
     */
    200: UserRef;
};

export type GetCurrentUserResponse = GetCurrentUserResponses[keyof GetCurrentUserResponses];

export type ExecuteWorkflowData = {
    body: ExecuteWorkflow;
    headers?: {
        /**
         * The rid of the conversation the request is made for, when it is made for one: a resource the request creates is recorded as made in that conversation, and one it reads as read by it.
         */
        'Texera-Conversation'?: Rid;
        /**
         * The name of the agent, as people see it among those at work on a workflow and beside what it did.
         */
        'Texera-Agent'?: string;
        /**
         * The mode the agent works in. Left out, manual.
         */
        'Texera-Agent-Mode'?: AgentMode;
        /**
         * The message of the conversation that the agent answers, by its place in the conversation, starting at 1.
         */
        'Texera-Message'?: number;
    };
    path: {
        /**
         * The rid of the workflow.
         */
        rid: Rid;
    };
    query?: never;
    url: '/v1/workflows/{rid}/executions';
};

export type ExecuteWorkflowErrors = {
    /**
     * An unexpected error response.
     */
    default: Error;
};

export type ExecuteWorkflowError = ExecuteWorkflowErrors[keyof ExecuteWorkflowErrors];

export type ExecuteWorkflowResponses = {
    /**
     * The request has succeeded.
     */
    200: Execution;
};

export type ExecuteWorkflowResponse = ExecuteWorkflowResponses[keyof ExecuteWorkflowResponses];

export type GetExecutionData = {
    body?: never;
    headers?: {
        /**
         * The rid of the conversation the request is made for, when it is made for one: a resource the request creates is recorded as made in that conversation, and one it reads as read by it.
         */
        'Texera-Conversation'?: Rid;
        /**
         * The name of the agent, as people see it among those at work on a workflow and beside what it did.
         */
        'Texera-Agent'?: string;
        /**
         * The mode the agent works in. Left out, manual.
         */
        'Texera-Agent-Mode'?: AgentMode;
        /**
         * The message of the conversation that the agent answers, by its place in the conversation, starting at 1.
         */
        'Texera-Message'?: number;
    };
    path: {
        /**
         * The rid of the workflow.
         */
        rid: Rid;
        /**
         * The id of the execution.
         */
        eid: number;
    };
    query?: {
        /**
         * How many seconds to wait for the execution to end or to be paused before answering, from 0 to 50. Left out, it answers at once.
         */
        waitSeconds?: number;
    };
    url: '/v1/workflows/{rid}/executions/{eid}';
};

export type GetExecutionErrors = {
    /**
     * An unexpected error response.
     */
    default: Error;
};

export type GetExecutionError = GetExecutionErrors[keyof GetExecutionErrors];

export type GetExecutionResponses = {
    /**
     * The request has succeeded.
     */
    200: Execution;
};

export type GetExecutionResponse = GetExecutionResponses[keyof GetExecutionResponses];

export type GetOperatorExecutionHistoryData = {
    body?: never;
    path: {
        /**
         * The rid of the workflow.
         */
        rid: Rid;
        /**
         * The id of the execution.
         */
        eid: number;
        /**
         * The operation's id in the workflow.
         */
        operatorId: string;
    };
    query?: never;
    url: '/v1/workflows/{rid}/executions/{eid}/operators/{operatorId}/history';
};

export type GetOperatorExecutionHistoryErrors = {
    /**
     * An unexpected error response.
     */
    default: Error;
};

export type GetOperatorExecutionHistoryError = GetOperatorExecutionHistoryErrors[keyof GetOperatorExecutionHistoryErrors];

export type GetOperatorExecutionHistoryResponses = {
    /**
     * The request has succeeded.
     */
    200: OperatorExecutionHistory;
};

export type GetOperatorExecutionHistoryResponse = GetOperatorExecutionHistoryResponses[keyof GetOperatorExecutionHistoryResponses];

export type ReadExecutionResultData = {
    body?: never;
    headers?: {
        /**
         * The rid of the conversation the request is made for, when it is made for one: a resource the request creates is recorded as made in that conversation, and one it reads as read by it.
         */
        'Texera-Conversation'?: Rid;
        /**
         * The name of the agent, as people see it among those at work on a workflow and beside what it did.
         */
        'Texera-Agent'?: string;
        /**
         * The mode the agent works in. Left out, manual.
         */
        'Texera-Agent-Mode'?: AgentMode;
        /**
         * The message of the conversation that the agent answers, by its place in the conversation, starting at 1.
         */
        'Texera-Message'?: number;
    };
    path: {
        /**
         * The rid of the workflow.
         */
        rid: Rid;
        /**
         * The id of the execution.
         */
        eid: number;
        /**
         * The result, by its id on the workflow.
         */
        result: string;
    };
    query?: {
        /**
         * Which page of the rows, from 1. Left out, the first.
         */
        page?: number;
        /**
         * How many rows a page has, at most 200. Left out, 20.
         */
        limit?: number;
    };
    url: '/v1/workflows/{rid}/executions/{eid}/results/{result}';
};

export type ReadExecutionResultErrors = {
    /**
     * An unexpected error response.
     */
    default: Error;
};

export type ReadExecutionResultError = ReadExecutionResultErrors[keyof ReadExecutionResultErrors];

export type ReadExecutionResultResponses = {
    /**
     * The request has succeeded.
     */
    200: ExecutionResult;
};

export type ReadExecutionResultResponse = ReadExecutionResultResponses[keyof ReadExecutionResultResponses];

export type GetWorkflowGraphData = {
    body?: never;
    headers?: {
        /**
         * The rid of the conversation the request is made for, when it is made for one: a resource the request creates is recorded as made in that conversation, and one it reads as read by it.
         */
        'Texera-Conversation'?: Rid;
        /**
         * The name of the agent, as people see it among those at work on a workflow and beside what it did.
         */
        'Texera-Agent'?: string;
        /**
         * The mode the agent works in. Left out, manual.
         */
        'Texera-Agent-Mode'?: AgentMode;
        /**
         * The message of the conversation that the agent answers, by its place in the conversation, starting at 1.
         */
        'Texera-Message'?: number;
    };
    path: {
        /**
         * The rid of the workflow.
         */
        rid: Rid;
    };
    query?: never;
    url: '/v1/workflows/{rid}/graph';
};

export type GetWorkflowGraphErrors = {
    /**
     * An unexpected error response.
     */
    default: Error;
};

export type GetWorkflowGraphError = GetWorkflowGraphErrors[keyof GetWorkflowGraphErrors];

export type GetWorkflowGraphResponses = {
    /**
     * The request has succeeded.
     */
    200: WorkflowGraph;
};

export type GetWorkflowGraphResponse = GetWorkflowGraphResponses[keyof GetWorkflowGraphResponses];

export type EditWorkflowData = {
    body: WorkflowEdit;
    headers?: {
        /**
         * The rid of the conversation the request is made for, when it is made for one: a resource the request creates is recorded as made in that conversation, and one it reads as read by it.
         */
        'Texera-Conversation'?: Rid;
        /**
         * The name of the agent, as people see it among those at work on a workflow and beside what it did.
         */
        'Texera-Agent'?: string;
        /**
         * The mode the agent works in. Left out, manual.
         */
        'Texera-Agent-Mode'?: AgentMode;
        /**
         * The message of the conversation that the agent answers, by its place in the conversation, starting at 1.
         */
        'Texera-Message'?: number;
    };
    path: {
        /**
         * The rid of the workflow.
         */
        rid: Rid;
    };
    query?: never;
    url: '/v1/workflows/{rid}/graph';
};

export type EditWorkflowErrors = {
    /**
     * An unexpected error response.
     */
    default: Error;
};

export type EditWorkflowError = EditWorkflowErrors[keyof EditWorkflowErrors];

export type EditWorkflowResponses = {
    /**
     * The request has succeeded.
     */
    200: EditedWorkflow;
};

export type EditWorkflowResponse = EditWorkflowResponses[keyof EditWorkflowResponses];

export type ListOperatorExecutionsData = {
    body?: never;
    path: {
        /**
         * The rid of the workflow.
         */
        rid: Rid;
        /**
         * The operation's id in the workflow.
         */
        operatorId: string;
    };
    query?: {
        /**
         * The most items to answer with.
         */
        limit?: number;
        /**
         * Where the page starts: the `nextCursor` of the page before it. Left out for the first page.
         */
        cursor?: string;
    };
    url: '/v1/workflows/{rid}/operators/{operatorId}/executions';
};

export type ListOperatorExecutionsErrors = {
    /**
     * An unexpected error response.
     */
    default: Error;
};

export type ListOperatorExecutionsError = ListOperatorExecutionsErrors[keyof ListOperatorExecutionsErrors];

export type ListOperatorExecutionsResponses = {
    /**
     * The request has succeeded.
     */
    200: OperatorExecutionPage;
};

export type ListOperatorExecutionsResponse = ListOperatorExecutionsResponses[keyof ListOperatorExecutionsResponses];

export type ListResourcesData = {
    body?: never;
    headers?: {
        /**
         * The rid of the conversation the request is made for, when it is made for one: a resource the request creates is recorded as made in that conversation, and one it reads as read by it.
         */
        'Texera-Conversation'?: Rid;
    };
    path: {
        /**
         * The kind of resource, in the plural, as paths name it: `workflows` for a workflow, `computing-units` for a computing unit.
         */
        kind: KindPlural;
    };
    query?: {
        /**
         * Words to look for in the names and the descriptions.
         */
        q?: string;
        /**
         * True for only what others shared with the caller: what the caller may read and does not own.
         */
        shared?: boolean;
        /**
         * Only what one conversation made: the rid of that conversation.
         */
        createdIn?: Rid;
        /**
         * Only what is in one project: the rid of that project.
         */
        project?: Rid;
        /**
         * The most items to answer with.
         */
        limit?: number;
        /**
         * Where the page starts: the `nextCursor` of the page before it. Left out for the first page.
         */
        cursor?: string;
    };
    url: '/v1/{kind}';
};

export type ListResourcesErrors = {
    /**
     * An unexpected error response.
     */
    default: Error;
};

export type ListResourcesError = ListResourcesErrors[keyof ListResourcesErrors];

export type ListResourcesResponses = {
    /**
     * The request has succeeded.
     */
    200: ResourcePage;
};

export type ListResourcesResponse = ListResourcesResponses[keyof ListResourcesResponses];

export type DeleteResourceData = {
    body?: never;
    path: {
        /**
         * The kind of resource, in the plural, as paths name it: `workflows` for a workflow, `computing-units` for a computing unit.
         */
        kind: KindPlural;
        /**
         * The rid of the resource.
         */
        rid: Rid;
    };
    query?: never;
    url: '/v1/{kind}/{rid}';
};

export type DeleteResourceErrors = {
    /**
     * An unexpected error response.
     */
    default: Error;
};

export type DeleteResourceError = DeleteResourceErrors[keyof DeleteResourceErrors];

export type DeleteResourceResponses = {
    /**
     * There is no content to send for this request, but the headers may be useful.
     */
    204: void;
};

export type DeleteResourceResponse = DeleteResourceResponses[keyof DeleteResourceResponses];

export type GetResourceOfKindData = {
    body?: never;
    headers?: {
        /**
         * The rid of the conversation the request is made for, when it is made for one: a resource the request creates is recorded as made in that conversation, and one it reads as read by it.
         */
        'Texera-Conversation'?: Rid;
    };
    path: {
        /**
         * The kind of resource, in the plural, as paths name it: `workflows` for a workflow, `computing-units` for a computing unit.
         */
        kind: KindPlural;
        /**
         * The rid of the resource.
         */
        rid: Rid;
    };
    query?: never;
    url: '/v1/{kind}/{rid}';
};

export type GetResourceOfKindErrors = {
    /**
     * An unexpected error response.
     */
    default: Error;
};

export type GetResourceOfKindError = GetResourceOfKindErrors[keyof GetResourceOfKindErrors];

export type GetResourceOfKindResponses = {
    /**
     * The request has succeeded.
     */
    200: Resource;
};

export type GetResourceOfKindResponse = GetResourceOfKindResponses[keyof GetResourceOfKindResponses];

export type UpdateResourceData = {
    body: UpdateResource;
    path: {
        /**
         * The kind of resource, in the plural, as paths name it: `workflows` for a workflow, `computing-units` for a computing unit.
         */
        kind: KindPlural;
        /**
         * The rid of the resource.
         */
        rid: Rid;
    };
    query?: never;
    url: '/v1/{kind}/{rid}';
};

export type UpdateResourceErrors = {
    /**
     * An unexpected error response.
     */
    default: Error;
};

export type UpdateResourceError = UpdateResourceErrors[keyof UpdateResourceErrors];

export type UpdateResourceResponses = {
    /**
     * The request has succeeded.
     */
    200: Resource;
};

export type UpdateResourceResponse = UpdateResourceResponses[keyof UpdateResourceResponses];

export type ListAccessData = {
    body?: never;
    path: {
        /**
         * The kind of resource, in the plural, as paths name it: `workflows` for a workflow, `computing-units` for a computing unit.
         */
        kind: KindPlural;
        /**
         * The rid of the resource.
         */
        rid: Rid;
    };
    query?: never;
    url: '/v1/{kind}/{rid}/access';
};

export type ListAccessErrors = {
    /**
     * An unexpected error response.
     */
    default: Error;
};

export type ListAccessError = ListAccessErrors[keyof ListAccessErrors];

export type ListAccessResponses = {
    /**
     * The request has succeeded.
     */
    200: AccessList;
};

export type ListAccessResponse = ListAccessResponses[keyof ListAccessResponses];

export type RevokeAccessData = {
    body?: never;
    path: {
        /**
         * The kind of resource, in the plural, as paths name it: `workflows` for a workflow, `computing-units` for a computing unit.
         */
        kind: KindPlural;
        /**
         * The rid of the resource.
         */
        rid: Rid;
        /**
         * The uid of the user. `find_user` finds it from an email address.
         */
        uid: Uid;
    };
    query?: never;
    url: '/v1/{kind}/{rid}/access/{uid}';
};

export type RevokeAccessErrors = {
    /**
     * An unexpected error response.
     */
    default: Error;
};

export type RevokeAccessError = RevokeAccessErrors[keyof RevokeAccessErrors];

export type RevokeAccessResponses = {
    /**
     * There is no content to send for this request, but the headers may be useful.
     */
    204: void;
};

export type RevokeAccessResponse = RevokeAccessResponses[keyof RevokeAccessResponses];

export type GrantAccessData = {
    body: GrantAccess;
    path: {
        /**
         * The kind of resource, in the plural, as paths name it: `workflows` for a workflow, `computing-units` for a computing unit.
         */
        kind: KindPlural;
        /**
         * The rid of the resource.
         */
        rid: Rid;
        /**
         * The uid of the user. `find_user` finds it from an email address.
         */
        uid: Uid;
    };
    query?: never;
    url: '/v1/{kind}/{rid}/access/{uid}';
};

export type GrantAccessErrors = {
    /**
     * An unexpected error response.
     */
    default: Error;
};

export type GrantAccessError = GrantAccessErrors[keyof GrantAccessErrors];

export type GrantAccessResponses = {
    /**
     * The request has succeeded.
     */
    200: AccessEntry;
};

export type GrantAccessResponse = GrantAccessResponses[keyof GrantAccessResponses];

export type RemoveFromProjectData = {
    body?: never;
    path: {
        /**
         * The kind of resource, in the plural, as paths name it: `workflows` for a workflow, `computing-units` for a computing unit.
         */
        kind: KindPlural;
        /**
         * The rid of the resource.
         */
        rid: Rid;
    };
    query?: never;
    url: '/v1/{kind}/{rid}/project';
};

export type RemoveFromProjectErrors = {
    /**
     * An unexpected error response.
     */
    default: Error;
};

export type RemoveFromProjectError = RemoveFromProjectErrors[keyof RemoveFromProjectErrors];

export type RemoveFromProjectResponses = {
    /**
     * The request has succeeded.
     */
    200: Resource;
};

export type RemoveFromProjectResponse = RemoveFromProjectResponses[keyof RemoveFromProjectResponses];

export type MoveToProjectData = {
    body: MoveToProject;
    path: {
        /**
         * The kind of resource, in the plural, as paths name it: `workflows` for a workflow, `computing-units` for a computing unit.
         */
        kind: KindPlural;
        /**
         * The rid of the resource.
         */
        rid: Rid;
    };
    query?: never;
    url: '/v1/{kind}/{rid}/project';
};

export type MoveToProjectErrors = {
    /**
     * An unexpected error response.
     */
    default: Error;
};

export type MoveToProjectError = MoveToProjectErrors[keyof MoveToProjectErrors];

export type MoveToProjectResponses = {
    /**
     * The request has succeeded.
     */
    200: Resource;
};

export type MoveToProjectResponse = MoveToProjectResponses[keyof MoveToProjectResponses];

export type ListVersionsData = {
    body?: never;
    headers?: {
        /**
         * The rid of the conversation the request is made for, when it is made for one: a resource the request creates is recorded as made in that conversation, and one it reads as read by it.
         */
        'Texera-Conversation'?: Rid;
    };
    path: {
        /**
         * The kind of resource, in the plural, as paths name it: `workflows` for a workflow, `computing-units` for a computing unit.
         */
        kind: KindPlural;
        /**
         * The rid of the resource.
         */
        rid: Rid;
    };
    query?: never;
    url: '/v1/{kind}/{rid}/versions';
};

export type ListVersionsErrors = {
    /**
     * An unexpected error response.
     */
    default: Error;
};

export type ListVersionsError = ListVersionsErrors[keyof ListVersionsErrors];

export type ListVersionsResponses = {
    /**
     * The request has succeeded.
     */
    200: VersionPage;
};

export type ListVersionsResponse = ListVersionsResponses[keyof ListVersionsResponses];

export type GetVersionData = {
    body?: never;
    headers?: {
        /**
         * The rid of the conversation the request is made for, when it is made for one: a resource the request creates is recorded as made in that conversation, and one it reads as read by it.
         */
        'Texera-Conversation'?: Rid;
    };
    path: {
        /**
         * The kind of resource, in the plural, as paths name it: `workflows` for a workflow, `computing-units` for a computing unit.
         */
        kind: KindPlural;
        /**
         * The rid of the resource.
         */
        rid: Rid;
        /**
         * The number of the version.
         */
        vno: Vno;
    };
    query?: never;
    url: '/v1/{kind}/{rid}/versions/{vno}';
};

export type GetVersionErrors = {
    /**
     * An unexpected error response.
     */
    default: Error;
};

export type GetVersionError = GetVersionErrors[keyof GetVersionErrors];

export type GetVersionResponses = {
    /**
     * The request has succeeded.
     */
    200: Version;
};

export type GetVersionResponse = GetVersionResponses[keyof GetVersionResponses];
