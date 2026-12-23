// Generated from the Texera API contract (api/) by @hey-api/openapi-ts. Do not edit.

import type { Client, ClientMeta, Options as Options2, RequestResult, TDataShape } from './client';
import { client } from './client.gen';
import type { AddExternalResourceData, AddExternalResourceErrors, AddExternalResourceResponses, AppendMessagesData, AppendMessagesErrors, AppendMessagesResponses, CreateConversationData, CreateConversationErrors, CreateConversationResponses, CreateEnvironmentData, CreateEnvironmentErrors, CreateEnvironmentResponses, CreateEnvironmentVersionData, CreateEnvironmentVersionErrors, CreateEnvironmentVersionResponses, CreateProjectData, CreateProjectErrors, CreateProjectResponses, DeleteConversationData, DeleteConversationErrors, DeleteConversationResponses, DeleteEnvironmentData, DeleteEnvironmentErrors, DeleteEnvironmentResponses, DeleteExternalResourceData, DeleteExternalResourceErrors, DeleteExternalResourceResponses, DeleteResourceData, DeleteResourceErrors, DeleteResourceResponses, EditWorkflowData, EditWorkflowErrors, EditWorkflowResponses, EvaluateAccessData, EvaluateAccessErrors, EvaluateAccessResponses, ExecuteWorkflowData, ExecuteWorkflowErrors, ExecuteWorkflowResponses, FindUserData, FindUserErrors, FindUserResponses, GetConversationData, GetConversationErrors, GetConversationResourcesData, GetConversationResourcesErrors, GetConversationResourcesResponses, GetConversationResponses, GetCurrentUserData, GetCurrentUserErrors, GetCurrentUserResponses, GetEnvironmentData, GetEnvironmentErrors, GetEnvironmentResponses, GetEnvironmentVersionData, GetEnvironmentVersionErrors, GetEnvironmentVersionResponses, GetExecutionData, GetExecutionErrors, GetExecutionResponses, GetExternalResourceData, GetExternalResourceErrors, GetExternalResourceResponses, GetLineageData, GetLineageErrors, GetLineageResponses, GetOperatorExecutionHistoryData, GetOperatorExecutionHistoryErrors, GetOperatorExecutionHistoryResponses, GetOperatorSchemasData, GetOperatorSchemasErrors, GetOperatorSchemasResponses, GetResourceData, GetResourceErrors, GetResourceOfKindData, GetResourceOfKindErrors, GetResourceOfKindResponses, GetResourceResponses, GetVersionData, GetVersionErrors, GetVersionResponses, GetWorkflowGraphData, GetWorkflowGraphErrors, GetWorkflowGraphResponses, GrantAccessData, GrantAccessErrors, GrantAccessResponses, ListAccessData, ListAccessErrors, ListAccessResponses, ListConversationsData, ListConversationsErrors, ListConversationsResponses, ListEnvironmentsData, ListEnvironmentsErrors, ListEnvironmentsResponses, ListEnvironmentVersionsData, ListEnvironmentVersionsErrors, ListEnvironmentVersionsResponses, ListExternalResourceFilesData, ListExternalResourceFilesErrors, ListExternalResourceFilesResponses, ListExternalResourcesData, ListExternalResourcesErrors, ListExternalResourcesResponses, ListMessagesData, ListMessagesErrors, ListMessagesResponses, ListOperatorExecutionsData, ListOperatorExecutionsErrors, ListOperatorExecutionsResponses, ListOperatorTypesData, ListOperatorTypesErrors, ListOperatorTypesResponses, ListProjectsData, ListProjectsErrors, ListProjectsResponses, ListResourcesData, ListResourcesErrors, ListResourcesResponses, ListVersionsData, ListVersionsErrors, ListVersionsResponses, MoveEnvironmentToProjectData, MoveEnvironmentToProjectErrors, MoveEnvironmentToProjectResponses, MoveToProjectData, MoveToProjectErrors, MoveToProjectResponses, ReadExecutionResultData, ReadExecutionResultErrors, ReadExecutionResultResponses, ReadExternalResourceFileData, ReadExternalResourceFileErrors, ReadExternalResourceFileResponses, RecordReadData, RecordReadErrors, RecordReadResponses, RemoveEnvironmentFromProjectData, RemoveEnvironmentFromProjectErrors, RemoveEnvironmentFromProjectResponses, RemoveFromProjectData, RemoveFromProjectErrors, RemoveFromProjectResponses, RevokeAccessData, RevokeAccessErrors, RevokeAccessResponses, SearchResourcesData, SearchResourcesErrors, SearchResourcesResponses, UpdateConversationData, UpdateConversationErrors, UpdateConversationResponses, UpdateEnvironmentData, UpdateEnvironmentErrors, UpdateEnvironmentResponses, UpdateExternalResourceData, UpdateExternalResourceErrors, UpdateExternalResourceResponses, UpdateResourceData, UpdateResourceErrors, UpdateResourceResponses } from './types.gen';

export type Options<TData extends TDataShape = TDataShape, ThrowOnError extends boolean = boolean, TResponse = unknown> = Options2<TData, ThrowOnError, TResponse> & {
    /**
     * You can provide a client instance returned by `createClient()` instead of
     * individual options. This might be also useful if you want to implement a
     * custom client.
     */
    client?: Client;
    /**
     * You can pass arbitrary values through the `meta` object. This can be
     * used to access values that aren't defined as part of the SDK function.
     */
    meta?: keyof ClientMeta extends never ? Record<string, unknown> : ClientMeta;
};

/**
 * Check the caller's access to one resource, for a service that must decide before it serves them.
 */
export const evaluateAccess = <ThrowOnError extends boolean = false>(options: Options<EvaluateAccessData, ThrowOnError>): RequestResult<EvaluateAccessResponses, EvaluateAccessErrors, ThrowOnError> => (options.client ?? client).post<EvaluateAccessResponses, EvaluateAccessErrors, ThrowOnError>({
    security: [{ scheme: 'bearer', type: 'http' }],
    url: '/v1/access/evaluation',
    ...options,
    headers: {
        'Content-Type': 'application/json',
        ...options.headers
    }
});

/**
 * List the conversations the caller may read, the one with the newest activity first.
 */
export const listConversations = <ThrowOnError extends boolean = false>(options?: Options<ListConversationsData, ThrowOnError>): RequestResult<ListConversationsResponses, ListConversationsErrors, ThrowOnError> => (options?.client ?? client).get<ListConversationsResponses, ListConversationsErrors, ThrowOnError>({
    security: [{ scheme: 'bearer', type: 'http' }],
    url: '/v1/conversations',
    ...options
});

/**
 * Start a conversation, which the caller owns.
 */
export const createConversation = <ThrowOnError extends boolean = false>(options: Options<CreateConversationData, ThrowOnError>): RequestResult<CreateConversationResponses, CreateConversationErrors, ThrowOnError> => (options.client ?? client).post<CreateConversationResponses, CreateConversationErrors, ThrowOnError>({
    security: [{ scheme: 'bearer', type: 'http' }],
    url: '/v1/conversations',
    ...options,
    headers: {
        'Content-Type': 'application/json',
        ...options.headers
    }
});

/**
 * Delete a conversation, with its messages.
 */
export const deleteConversation = <ThrowOnError extends boolean = false>(options: Options<DeleteConversationData, ThrowOnError>): RequestResult<DeleteConversationResponses, DeleteConversationErrors, ThrowOnError> => (options.client ?? client).delete<DeleteConversationResponses, DeleteConversationErrors, ThrowOnError>({
    security: [{ scheme: 'bearer', type: 'http' }],
    url: '/v1/conversations/{rid}',
    ...options
});

/**
 * Read one conversation.
 */
export const getConversation = <ThrowOnError extends boolean = false>(options: Options<GetConversationData, ThrowOnError>): RequestResult<GetConversationResponses, GetConversationErrors, ThrowOnError> => (options.client ?? client).get<GetConversationResponses, GetConversationErrors, ThrowOnError>({
    security: [{ scheme: 'bearer', type: 'http' }],
    url: '/v1/conversations/{rid}',
    ...options
});

/**
 * Change a conversation: its name, its description, whether it is public, the workflow it is about.
 */
export const updateConversation = <ThrowOnError extends boolean = false>(options: Options<UpdateConversationData, ThrowOnError>): RequestResult<UpdateConversationResponses, UpdateConversationErrors, ThrowOnError> => (options.client ?? client).patch<UpdateConversationResponses, UpdateConversationErrors, ThrowOnError>({
    security: [{ scheme: 'bearer', type: 'http' }],
    url: '/v1/conversations/{rid}',
    ...options,
    headers: {
        'Content-Type': 'application/json',
        ...options.headers
    }
});

/**
 * Read the messages of a conversation, in their order.
 */
export const listMessages = <ThrowOnError extends boolean = false>(options: Options<ListMessagesData, ThrowOnError>): RequestResult<ListMessagesResponses, ListMessagesErrors, ThrowOnError> => (options.client ?? client).get<ListMessagesResponses, ListMessagesErrors, ThrowOnError>({
    security: [{ scheme: 'bearer', type: 'http' }],
    url: '/v1/conversations/{rid}/messages',
    ...options
});

/**
 * Append messages to a conversation. The answer holds only the messages appended, as they were stored.
 */
export const appendMessages = <ThrowOnError extends boolean = false>(options: Options<AppendMessagesData, ThrowOnError>): RequestResult<AppendMessagesResponses, AppendMessagesErrors, ThrowOnError> => (options.client ?? client).post<AppendMessagesResponses, AppendMessagesErrors, ThrowOnError>({
    security: [{ scheme: 'bearer', type: 'http' }],
    url: '/v1/conversations/{rid}/messages',
    ...options,
    headers: {
        'Content-Type': 'application/json',
        ...options.headers
    }
});

/**
 * Record that a conversation read a resource.
 */
export const recordRead = <ThrowOnError extends boolean = false>(options: Options<RecordReadData, ThrowOnError>): RequestResult<RecordReadResponses, RecordReadErrors, ThrowOnError> => (options.client ?? client).post<RecordReadResponses, RecordReadErrors, ThrowOnError>({
    security: [{ scheme: 'bearer', type: 'http' }],
    url: '/v1/conversations/{rid}/reads',
    ...options,
    headers: {
        'Content-Type': 'application/json',
        ...options.headers
    }
});

/**
 * Read what a conversation made and what it read.
 */
export const getConversationResources = <ThrowOnError extends boolean = false>(options: Options<GetConversationResourcesData, ThrowOnError>): RequestResult<GetConversationResourcesResponses, GetConversationResourcesErrors, ThrowOnError> => (options.client ?? client).get<GetConversationResourcesResponses, GetConversationResourcesErrors, ThrowOnError>({
    security: [{ scheme: 'bearer', type: 'http' }],
    url: '/v1/conversations/{rid}/resources',
    ...options
});

/**
 * List the resources of this kind that the caller may read, newest first.
 */
export const listEnvironments = <ThrowOnError extends boolean = false>(options?: Options<ListEnvironmentsData, ThrowOnError>): RequestResult<ListEnvironmentsResponses, ListEnvironmentsErrors, ThrowOnError> => (options?.client ?? client).get<ListEnvironmentsResponses, ListEnvironmentsErrors, ThrowOnError>({
    security: [{ scheme: 'bearer', type: 'http' }],
    url: '/v1/environments',
    ...options
});

/**
 * Make a resource of this kind, which the caller owns.
 */
export const createEnvironment = <ThrowOnError extends boolean = false>(options: Options<CreateEnvironmentData, ThrowOnError>): RequestResult<CreateEnvironmentResponses, CreateEnvironmentErrors, ThrowOnError> => (options.client ?? client).post<CreateEnvironmentResponses, CreateEnvironmentErrors, ThrowOnError>({
    security: [{ scheme: 'bearer', type: 'http' }],
    url: '/v1/environments',
    ...options,
    headers: {
        'Content-Type': 'application/json',
        ...options.headers
    }
});

/**
 * Delete a resource of this kind.
 */
export const deleteEnvironment = <ThrowOnError extends boolean = false>(options: Options<DeleteEnvironmentData, ThrowOnError>): RequestResult<DeleteEnvironmentResponses, DeleteEnvironmentErrors, ThrowOnError> => (options.client ?? client).delete<DeleteEnvironmentResponses, DeleteEnvironmentErrors, ThrowOnError>({
    security: [{ scheme: 'bearer', type: 'http' }],
    url: '/v1/environments/{rid}',
    ...options
});

/**
 * Read one resource of this kind. Not found when the rid is of another kind.
 */
export const getEnvironment = <ThrowOnError extends boolean = false>(options: Options<GetEnvironmentData, ThrowOnError>): RequestResult<GetEnvironmentResponses, GetEnvironmentErrors, ThrowOnError> => (options.client ?? client).get<GetEnvironmentResponses, GetEnvironmentErrors, ThrowOnError>({
    security: [{ scheme: 'bearer', type: 'http' }],
    url: '/v1/environments/{rid}',
    ...options
});

/**
 * Change what every kind has in common: the name, the description, whether it is public.
 */
export const updateEnvironment = <ThrowOnError extends boolean = false>(options: Options<UpdateEnvironmentData, ThrowOnError>): RequestResult<UpdateEnvironmentResponses, UpdateEnvironmentErrors, ThrowOnError> => (options.client ?? client).patch<UpdateEnvironmentResponses, UpdateEnvironmentErrors, ThrowOnError>({
    security: [{ scheme: 'bearer', type: 'http' }],
    url: '/v1/environments/{rid}',
    ...options,
    headers: {
        'Content-Type': 'application/json',
        ...options.headers
    }
});

/**
 * Take a resource out of the project it is in, so it is in none. Its owner's to do.
 */
export const removeEnvironmentFromProject = <ThrowOnError extends boolean = false>(options: Options<RemoveEnvironmentFromProjectData, ThrowOnError>): RequestResult<RemoveEnvironmentFromProjectResponses, RemoveEnvironmentFromProjectErrors, ThrowOnError> => (options.client ?? client).delete<RemoveEnvironmentFromProjectResponses, RemoveEnvironmentFromProjectErrors, ThrowOnError>({
    security: [{ scheme: 'bearer', type: 'http' }],
    url: '/v1/environments/{rid}/project',
    ...options
});

/**
 * Put a resource into a project, out of the one it was in. Its owner's to do, who must be able to write in the project.
 */
export const moveEnvironmentToProject = <ThrowOnError extends boolean = false>(options: Options<MoveEnvironmentToProjectData, ThrowOnError>): RequestResult<MoveEnvironmentToProjectResponses, MoveEnvironmentToProjectErrors, ThrowOnError> => (options.client ?? client).put<MoveEnvironmentToProjectResponses, MoveEnvironmentToProjectErrors, ThrowOnError>({
    security: [{ scheme: 'bearer', type: 'http' }],
    url: '/v1/environments/{rid}/project',
    ...options,
    headers: {
        'Content-Type': 'application/json',
        ...options.headers
    }
});

/**
 * List the versions of a resource, newest first.
 */
export const listEnvironmentVersions = <ThrowOnError extends boolean = false>(options: Options<ListEnvironmentVersionsData, ThrowOnError>): RequestResult<ListEnvironmentVersionsResponses, ListEnvironmentVersionsErrors, ThrowOnError> => (options.client ?? client).get<ListEnvironmentVersionsResponses, ListEnvironmentVersionsErrors, ThrowOnError>({
    security: [{ scheme: 'bearer', type: 'http' }],
    url: '/v1/environments/{rid}/versions',
    ...options
});

/**
 * Make a new version of a resource, numbered one more than its newest.
 */
export const createEnvironmentVersion = <ThrowOnError extends boolean = false>(options: Options<CreateEnvironmentVersionData, ThrowOnError>): RequestResult<CreateEnvironmentVersionResponses, CreateEnvironmentVersionErrors, ThrowOnError> => (options.client ?? client).post<CreateEnvironmentVersionResponses, CreateEnvironmentVersionErrors, ThrowOnError>({
    security: [{ scheme: 'bearer', type: 'http' }],
    url: '/v1/environments/{rid}/versions',
    ...options,
    headers: {
        'Content-Type': 'application/json',
        ...options.headers
    }
});

/**
 * Read one version of a resource.
 */
export const getEnvironmentVersion = <ThrowOnError extends boolean = false>(options: Options<GetEnvironmentVersionData, ThrowOnError>): RequestResult<GetEnvironmentVersionResponses, GetEnvironmentVersionErrors, ThrowOnError> => (options.client ?? client).get<GetEnvironmentVersionResponses, GetEnvironmentVersionErrors, ThrowOnError>({
    security: [{ scheme: 'bearer', type: 'http' }],
    url: '/v1/environments/{rid}/versions/{vno}',
    ...options
});

/**
 * List the external resources the caller may read.
 */
export const listExternalResources = <ThrowOnError extends boolean = false>(options?: Options<ListExternalResourcesData, ThrowOnError>): RequestResult<ListExternalResourcesResponses, ListExternalResourcesErrors, ThrowOnError> => (options?.client ?? client).get<ListExternalResourcesResponses, ListExternalResourcesErrors, ThrowOnError>({
    security: [{ scheme: 'bearer', type: 'http' }],
    url: '/v1/external-resources',
    ...options
});

/**
 * Add an external resource, which the caller owns, by its address, pinned at the revision it is at now. Adding one the caller already added gives that one back as it is.
 */
export const addExternalResource = <ThrowOnError extends boolean = false>(options: Options<AddExternalResourceData, ThrowOnError>): RequestResult<AddExternalResourceResponses, AddExternalResourceErrors, ThrowOnError> => (options.client ?? client).post<AddExternalResourceResponses, AddExternalResourceErrors, ThrowOnError>({
    security: [{ scheme: 'bearer', type: 'http' }],
    url: '/v1/external-resources',
    ...options,
    headers: {
        'Content-Type': 'application/json',
        ...options.headers
    }
});

/**
 * Delete an external resource: what Texera keeps of it. The resource itself stays where it is kept.
 */
export const deleteExternalResource = <ThrowOnError extends boolean = false>(options: Options<DeleteExternalResourceData, ThrowOnError>): RequestResult<DeleteExternalResourceResponses, DeleteExternalResourceErrors, ThrowOnError> => (options.client ?? client).delete<DeleteExternalResourceResponses, DeleteExternalResourceErrors, ThrowOnError>({
    security: [{ scheme: 'bearer', type: 'http' }],
    url: '/v1/external-resources/{rid}',
    ...options
});

/**
 * Read one external resource.
 */
export const getExternalResource = <ThrowOnError extends boolean = false>(options: Options<GetExternalResourceData, ThrowOnError>): RequestResult<GetExternalResourceResponses, GetExternalResourceErrors, ThrowOnError> => (options.client ?? client).get<GetExternalResourceResponses, GetExternalResourceErrors, ThrowOnError>({
    security: [{ scheme: 'bearer', type: 'http' }],
    url: '/v1/external-resources/{rid}',
    ...options
});

/**
 * Change what every kind has in common: the name, the description, whether it is public.
 */
export const updateExternalResource = <ThrowOnError extends boolean = false>(options: Options<UpdateExternalResourceData, ThrowOnError>): RequestResult<UpdateExternalResourceResponses, UpdateExternalResourceErrors, ThrowOnError> => (options.client ?? client).patch<UpdateExternalResourceResponses, UpdateExternalResourceErrors, ThrowOnError>({
    security: [{ scheme: 'bearer', type: 'http' }],
    url: '/v1/external-resources/{rid}',
    ...options,
    headers: {
        'Content-Type': 'application/json',
        ...options.headers
    }
});

/**
 * Read one file of an external resource at its revision.
 */
export const readExternalResourceFile = <ThrowOnError extends boolean = false>(options: Options<ReadExternalResourceFileData, ThrowOnError>): RequestResult<ReadExternalResourceFileResponses, ReadExternalResourceFileErrors, ThrowOnError> => (options.client ?? client).get<ReadExternalResourceFileResponses, ReadExternalResourceFileErrors, ThrowOnError>({
    security: [{ scheme: 'bearer', type: 'http' }],
    url: '/v1/external-resources/{rid}/file',
    ...options
});

/**
 * List the files of an external resource at its revision.
 */
export const listExternalResourceFiles = <ThrowOnError extends boolean = false>(options: Options<ListExternalResourceFilesData, ThrowOnError>): RequestResult<ListExternalResourceFilesResponses, ListExternalResourceFilesErrors, ThrowOnError> => (options.client ?? client).get<ListExternalResourceFilesResponses, ListExternalResourceFilesErrors, ThrowOnError>({
    security: [{ scheme: 'bearer', type: 'http' }],
    url: '/v1/external-resources/{rid}/files',
    ...options
});

/**
 * Read the settings and the ports of operator types.
 */
export const getOperatorSchemas = <ThrowOnError extends boolean = false>(options: Options<GetOperatorSchemasData, ThrowOnError>): RequestResult<GetOperatorSchemasResponses, GetOperatorSchemasErrors, ThrowOnError> => (options.client ?? client).get<GetOperatorSchemasResponses, GetOperatorSchemasErrors, ThrowOnError>({
    security: [{ scheme: 'bearer', type: 'http' }],
    url: '/v1/operator-schemas',
    ...options
});

/**
 * List every operator type with what it does.
 */
export const listOperatorTypes = <ThrowOnError extends boolean = false>(options?: Options<ListOperatorTypesData, ThrowOnError>): RequestResult<ListOperatorTypesResponses, ListOperatorTypesErrors, ThrowOnError> => (options?.client ?? client).get<ListOperatorTypesResponses, ListOperatorTypesErrors, ThrowOnError>({
    security: [{ scheme: 'bearer', type: 'http' }],
    url: '/v1/operator-types',
    ...options
});

/**
 * List the projects the caller may read, newest first.
 */
export const listProjects = <ThrowOnError extends boolean = false>(options?: Options<ListProjectsData, ThrowOnError>): RequestResult<ListProjectsResponses, ListProjectsErrors, ThrowOnError> => (options?.client ?? client).get<ListProjectsResponses, ListProjectsErrors, ThrowOnError>({
    security: [{ scheme: 'bearer', type: 'http' }],
    url: '/v1/projects',
    ...options
});

/**
 * Make a project, which the caller owns. A project is shared with named people only, never made public, and goes into no project.
 */
export const createProject = <ThrowOnError extends boolean = false>(options: Options<CreateProjectData, ThrowOnError>): RequestResult<CreateProjectResponses, CreateProjectErrors, ThrowOnError> => (options.client ?? client).post<CreateProjectResponses, CreateProjectErrors, ThrowOnError>({
    security: [{ scheme: 'bearer', type: 'http' }],
    url: '/v1/projects',
    ...options,
    headers: {
        'Content-Type': 'application/json',
        ...options.headers
    }
});

/**
 * Search the resources the caller may read, across kinds.
 */
export const searchResources = <ThrowOnError extends boolean = false>(options?: Options<SearchResourcesData, ThrowOnError>): RequestResult<SearchResourcesResponses, SearchResourcesErrors, ThrowOnError> => (options?.client ?? client).get<SearchResourcesResponses, SearchResourcesErrors, ThrowOnError>({
    security: [{ scheme: 'bearer', type: 'http' }],
    url: '/v1/resources',
    ...options
});

/**
 * Read one resource of any kind, by its rid alone.
 */
export const getResource = <ThrowOnError extends boolean = false>(options: Options<GetResourceData, ThrowOnError>): RequestResult<GetResourceResponses, GetResourceErrors, ThrowOnError> => (options.client ?? client).get<GetResourceResponses, GetResourceErrors, ThrowOnError>({
    security: [{ scheme: 'bearer', type: 'http' }],
    url: '/v1/resources/{rid}',
    ...options
});

/**
 * The lineage of a resource. For a workflow: its executed versions and its newest, what each reads and was made from, their executions and results. For a dataset, a model or a repository, only what came of it: the workflow versions that read it or were made from it, their executions, and the results of the operators that use it and of those after them.
 */
export const getLineage = <ThrowOnError extends boolean = false>(options: Options<GetLineageData, ThrowOnError>): RequestResult<GetLineageResponses, GetLineageErrors, ThrowOnError> => (options.client ?? client).get<GetLineageResponses, GetLineageErrors, ThrowOnError>({
    security: [{ scheme: 'bearer', type: 'http' }],
    url: '/v1/resources/{rid}/lineage',
    ...options
});

/**
 * Find the user who has an email address. Not found when no user has it.
 */
export const findUser = <ThrowOnError extends boolean = false>(options: Options<FindUserData, ThrowOnError>): RequestResult<FindUserResponses, FindUserErrors, ThrowOnError> => (options.client ?? client).get<FindUserResponses, FindUserErrors, ThrowOnError>({
    security: [{ scheme: 'bearer', type: 'http' }],
    url: '/v1/users',
    ...options
});

/**
 * Read who the caller is.
 */
export const getCurrentUser = <ThrowOnError extends boolean = false>(options?: Options<GetCurrentUserData, ThrowOnError>): RequestResult<GetCurrentUserResponses, GetCurrentUserErrors, ThrowOnError> => (options?.client ?? client).get<GetCurrentUserResponses, GetCurrentUserErrors, ThrowOnError>({
    security: [{ scheme: 'bearer', type: 'http' }],
    url: '/v1/users/me',
    ...options
});

/**
 * Execute a workflow as it stands on a computing unit, and wait a short while for the execution to end. The caller must be able to read the workflow and to use the unit. An execution that an agent asks for in manual mode waits until a person approves it, the caller or anyone who may change the workflow, and then executes the workflow as it stood when it was asked for.
 */
export const executeWorkflow = <ThrowOnError extends boolean = false>(options: Options<ExecuteWorkflowData, ThrowOnError>): RequestResult<ExecuteWorkflowResponses, ExecuteWorkflowErrors, ThrowOnError> => (options.client ?? client).post<ExecuteWorkflowResponses, ExecuteWorkflowErrors, ThrowOnError>({
    security: [{ scheme: 'bearer', type: 'http' }],
    url: '/v1/workflows/{rid}/executions',
    ...options,
    headers: {
        'Content-Type': 'application/json',
        ...options.headers
    }
});

/**
 * Read an execution of a workflow as it stands, waiting a while for it to end where the request asks for that.
 */
export const getExecution = <ThrowOnError extends boolean = false>(options: Options<GetExecutionData, ThrowOnError>): RequestResult<GetExecutionResponses, GetExecutionErrors, ThrowOnError> => (options.client ?? client).get<GetExecutionResponses, GetExecutionErrors, ThrowOnError>({
    security: [{ scheme: 'bearer', type: 'http' }],
    url: '/v1/workflows/{rid}/executions/{eid}',
    ...options
});

/**
 * The history of what an operation made in an execution: its record, then, for each result it read, the record of the operation that made the rows it read, in that execution or in the earlier one whose kept result it reused, and so on, run by run, back to the versions of datasets and models it began from. Each record is there once, before those of what it read. A record the caller may not read, of an execution they did not create of a workflow they were not given access to, is left out, and the read that names it stays. The caller must be able to read the execution asked for.
 */
export const getOperatorExecutionHistory = <ThrowOnError extends boolean = false>(options: Options<GetOperatorExecutionHistoryData, ThrowOnError>): RequestResult<GetOperatorExecutionHistoryResponses, GetOperatorExecutionHistoryErrors, ThrowOnError> => (options.client ?? client).get<GetOperatorExecutionHistoryResponses, GetOperatorExecutionHistoryErrors, ThrowOnError>({
    security: [{ scheme: 'bearer', type: 'http' }],
    url: '/v1/workflows/{rid}/executions/{eid}/operators/{operatorId}/history',
    ...options
});

/**
 * Read a page of a result that an execution kept. The caller must have started the execution, or be able to use the computing unit it was executed on.
 */
export const readExecutionResult = <ThrowOnError extends boolean = false>(options: Options<ReadExecutionResultData, ThrowOnError>): RequestResult<ReadExecutionResultResponses, ReadExecutionResultErrors, ThrowOnError> => (options.client ?? client).get<ReadExecutionResultResponses, ReadExecutionResultErrors, ThrowOnError>({
    security: [{ scheme: 'bearer', type: 'http' }],
    url: '/v1/workflows/{rid}/executions/{eid}/results/{result}',
    ...options
});

/**
 * Read a workflow as it is being edited: the resources on it, and each operation with its settings, what it reads, what it makes and what is wrong with it.
 */
export const getWorkflowGraph = <ThrowOnError extends boolean = false>(options: Options<GetWorkflowGraphData, ThrowOnError>): RequestResult<GetWorkflowGraphResponses, GetWorkflowGraphErrors, ThrowOnError> => (options.client ?? client).get<GetWorkflowGraphResponses, GetWorkflowGraphErrors, ThrowOnError>({
    security: [{ scheme: 'bearer', type: 'http' }],
    url: '/v1/workflows/{rid}/graph',
    ...options
});

/**
 * Change a workflow with one batch: operations to write, new ones and changes to ones it has, each with what it reads, and what to delete. The batch is checked as a whole and made as one change, which everyone who has the workflow open sees at once, and is saved before the answer. A batch with a mistake changes nothing, and the refusal names every mistake.
 */
export const editWorkflow = <ThrowOnError extends boolean = false>(options: Options<EditWorkflowData, ThrowOnError>): RequestResult<EditWorkflowResponses, EditWorkflowErrors, ThrowOnError> => (options.client ?? client).patch<EditWorkflowResponses, EditWorkflowErrors, ThrowOnError>({
    security: [{ scheme: 'bearer', type: 'http' }],
    url: '/v1/workflows/{rid}/graph',
    ...options,
    headers: {
        'Content-Type': 'application/json',
        ...options.headers
    }
});

/**
 * The executions of an operation of a workflow, newest first, each with what it recorded of the operation: all of them for whoever owns the workflow or was given access to it, and only their own for anyone else who may read it. The words of the chat message an execution answers reach only a caller who may read the chat.
 */
export const listOperatorExecutions = <ThrowOnError extends boolean = false>(options: Options<ListOperatorExecutionsData, ThrowOnError>): RequestResult<ListOperatorExecutionsResponses, ListOperatorExecutionsErrors, ThrowOnError> => (options.client ?? client).get<ListOperatorExecutionsResponses, ListOperatorExecutionsErrors, ThrowOnError>({
    security: [{ scheme: 'bearer', type: 'http' }],
    url: '/v1/workflows/{rid}/operators/{operatorId}/executions',
    ...options
});

/**
 * List the resources of one kind that the caller may read.
 */
export const listResources = <ThrowOnError extends boolean = false>(options: Options<ListResourcesData, ThrowOnError>): RequestResult<ListResourcesResponses, ListResourcesErrors, ThrowOnError> => (options.client ?? client).get<ListResourcesResponses, ListResourcesErrors, ThrowOnError>({
    security: [{ scheme: 'bearer', type: 'http' }],
    url: '/v1/{kind}',
    ...options
});

/**
 * Delete a resource.
 */
export const deleteResource = <ThrowOnError extends boolean = false>(options: Options<DeleteResourceData, ThrowOnError>): RequestResult<DeleteResourceResponses, DeleteResourceErrors, ThrowOnError> => (options.client ?? client).delete<DeleteResourceResponses, DeleteResourceErrors, ThrowOnError>({
    security: [{ scheme: 'bearer', type: 'http' }],
    url: '/v1/{kind}/{rid}',
    ...options
});

/**
 * Read one resource under its kind. Not found when the rid is of another kind.
 */
export const getResourceOfKind = <ThrowOnError extends boolean = false>(options: Options<GetResourceOfKindData, ThrowOnError>): RequestResult<GetResourceOfKindResponses, GetResourceOfKindErrors, ThrowOnError> => (options.client ?? client).get<GetResourceOfKindResponses, GetResourceOfKindErrors, ThrowOnError>({
    security: [{ scheme: 'bearer', type: 'http' }],
    url: '/v1/{kind}/{rid}',
    ...options
});

/**
 * Change what every kind has in common: the name, the description, whether it is public.
 */
export const updateResource = <ThrowOnError extends boolean = false>(options: Options<UpdateResourceData, ThrowOnError>): RequestResult<UpdateResourceResponses, UpdateResourceErrors, ThrowOnError> => (options.client ?? client).patch<UpdateResourceResponses, UpdateResourceErrors, ThrowOnError>({
    security: [{ scheme: 'bearer', type: 'http' }],
    url: '/v1/{kind}/{rid}',
    ...options,
    headers: {
        'Content-Type': 'application/json',
        ...options.headers
    }
});

/**
 * Read who a resource is shared with.
 */
export const listAccess = <ThrowOnError extends boolean = false>(options: Options<ListAccessData, ThrowOnError>): RequestResult<ListAccessResponses, ListAccessErrors, ThrowOnError> => (options.client ?? client).get<ListAccessResponses, ListAccessErrors, ThrowOnError>({
    security: [{ scheme: 'bearer', type: 'http' }],
    url: '/v1/{kind}/{rid}/access',
    ...options
});

/**
 * Stop sharing a resource with a user. Write to take back someone else's access; read is enough to give up your own.
 */
export const revokeAccess = <ThrowOnError extends boolean = false>(options: Options<RevokeAccessData, ThrowOnError>): RequestResult<RevokeAccessResponses, RevokeAccessErrors, ThrowOnError> => (options.client ?? client).delete<RevokeAccessResponses, RevokeAccessErrors, ThrowOnError>({
    security: [{ scheme: 'bearer', type: 'http' }],
    url: '/v1/{kind}/{rid}/access/{uid}',
    ...options
});

/**
 * Share a resource with a user, or change what they were given.
 */
export const grantAccess = <ThrowOnError extends boolean = false>(options: Options<GrantAccessData, ThrowOnError>): RequestResult<GrantAccessResponses, GrantAccessErrors, ThrowOnError> => (options.client ?? client).put<GrantAccessResponses, GrantAccessErrors, ThrowOnError>({
    security: [{ scheme: 'bearer', type: 'http' }],
    url: '/v1/{kind}/{rid}/access/{uid}',
    ...options,
    headers: {
        'Content-Type': 'application/json',
        ...options.headers
    }
});

/**
 * Take a resource out of the project it is in, so it is in none. Its owner's to do.
 */
export const removeFromProject = <ThrowOnError extends boolean = false>(options: Options<RemoveFromProjectData, ThrowOnError>): RequestResult<RemoveFromProjectResponses, RemoveFromProjectErrors, ThrowOnError> => (options.client ?? client).delete<RemoveFromProjectResponses, RemoveFromProjectErrors, ThrowOnError>({
    security: [{ scheme: 'bearer', type: 'http' }],
    url: '/v1/{kind}/{rid}/project',
    ...options
});

/**
 * Put a resource into a project, out of the one it was in. Its owner's to do, who must be able to write in the project. A project goes into no project.
 */
export const moveToProject = <ThrowOnError extends boolean = false>(options: Options<MoveToProjectData, ThrowOnError>): RequestResult<MoveToProjectResponses, MoveToProjectErrors, ThrowOnError> => (options.client ?? client).put<MoveToProjectResponses, MoveToProjectErrors, ThrowOnError>({
    security: [{ scheme: 'bearer', type: 'http' }],
    url: '/v1/{kind}/{rid}/project',
    ...options,
    headers: {
        'Content-Type': 'application/json',
        ...options.headers
    }
});

/**
 * List the versions of a resource, newest first. A resource of a kind that keeps no versions has none.
 */
export const listVersions = <ThrowOnError extends boolean = false>(options: Options<ListVersionsData, ThrowOnError>): RequestResult<ListVersionsResponses, ListVersionsErrors, ThrowOnError> => (options.client ?? client).get<ListVersionsResponses, ListVersionsErrors, ThrowOnError>({
    security: [{ scheme: 'bearer', type: 'http' }],
    url: '/v1/{kind}/{rid}/versions',
    ...options
});

/**
 * Read one version of a resource.
 */
export const getVersion = <ThrowOnError extends boolean = false>(options: Options<GetVersionData, ThrowOnError>): RequestResult<GetVersionResponses, GetVersionErrors, ThrowOnError> => (options.client ?? client).get<GetVersionResponses, GetVersionErrors, ThrowOnError>({
    security: [{ scheme: 'bearer', type: 'http' }],
    url: '/v1/{kind}/{rid}/versions/{vno}',
    ...options
});
