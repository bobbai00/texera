// Generated from the Texera API contract (api/) by @hey-api/openapi-ts. Do not edit.

import { type InfiniteData, infiniteQueryOptions, queryOptions, type UseMutationOptions } from '@tanstack/react-query';

import { client } from '../client.gen';
import { addExternalResource, appendMessages, createConversation, createEnvironment, createEnvironmentVersion, createProject, createSession, deleteConversation, deleteEnvironment, deleteExternalResource, deleteResource, evaluateAccess, executeWorkflow, findUser, getConversation, getConversationResources, getCurrentUser, getEnvironment, getEnvironmentVersion, getExecution, getExternalResource, getLineage, getResource, getResourceOfKind, getVersion, grantAccess, listAccess, listConversations, listEnvironments, listEnvironmentVersions, listExternalResourceFiles, listExternalResources, listMessages, listProjects, listResources, listSessions, listVersions, moveEnvironmentToProject, moveToProject, type Options, readExecutionResult, readExternalResourceFile, recordRead, removeEnvironmentFromProject, removeFromProject, revokeAccess, searchResources, updateConversation, updateEnvironment, updateExternalResource, updateResource } from '../sdk.gen';
import type { AddExternalResourceData, AddExternalResourceError, AddExternalResourceResponse, AppendMessagesData, AppendMessagesError, AppendMessagesResponse, CreateConversationData, CreateConversationError, CreateConversationResponse, CreateEnvironmentData, CreateEnvironmentError, CreateEnvironmentResponse, CreateEnvironmentVersionData, CreateEnvironmentVersionError, CreateEnvironmentVersionResponse, CreateProjectData, CreateProjectError, CreateProjectResponse, CreateSessionData, CreateSessionError, CreateSessionResponse, DeleteConversationData, DeleteConversationError, DeleteConversationResponse, DeleteEnvironmentData, DeleteEnvironmentError, DeleteEnvironmentResponse, DeleteExternalResourceData, DeleteExternalResourceError, DeleteExternalResourceResponse, DeleteResourceData, DeleteResourceError, DeleteResourceResponse, EvaluateAccessData, EvaluateAccessError, EvaluateAccessResponse, ExecuteWorkflowData, ExecuteWorkflowError, ExecuteWorkflowResponse, FindUserData, FindUserError, FindUserResponse, GetConversationData, GetConversationError, GetConversationResourcesData, GetConversationResourcesError, GetConversationResourcesResponse, GetConversationResponse, GetCurrentUserData, GetCurrentUserError, GetCurrentUserResponse, GetEnvironmentData, GetEnvironmentError, GetEnvironmentResponse, GetEnvironmentVersionData, GetEnvironmentVersionError, GetEnvironmentVersionResponse, GetExecutionData, GetExecutionError, GetExecutionResponse, GetExternalResourceData, GetExternalResourceError, GetExternalResourceResponse, GetLineageData, GetLineageError, GetLineageResponse, GetResourceData, GetResourceError, GetResourceOfKindData, GetResourceOfKindError, GetResourceOfKindResponse, GetResourceResponse, GetVersionData, GetVersionError, GetVersionResponse, GrantAccessData, GrantAccessError, GrantAccessResponse, ListAccessData, ListAccessError, ListAccessResponse, ListConversationsData, ListConversationsError, ListConversationsResponse, ListEnvironmentsData, ListEnvironmentsError, ListEnvironmentsResponse, ListEnvironmentVersionsData, ListEnvironmentVersionsError, ListEnvironmentVersionsResponse, ListExternalResourceFilesData, ListExternalResourceFilesError, ListExternalResourceFilesResponse, ListExternalResourcesData, ListExternalResourcesError, ListExternalResourcesResponse, ListMessagesData, ListMessagesError, ListMessagesResponse, ListProjectsData, ListProjectsError, ListProjectsResponse, ListResourcesData, ListResourcesError, ListResourcesResponse, ListSessionsData, ListSessionsError, ListSessionsResponse, ListVersionsData, ListVersionsError, ListVersionsResponse, MoveEnvironmentToProjectData, MoveEnvironmentToProjectError, MoveEnvironmentToProjectResponse, MoveToProjectData, MoveToProjectError, MoveToProjectResponse, ReadExecutionResultData, ReadExecutionResultError, ReadExecutionResultResponse, ReadExternalResourceFileData, ReadExternalResourceFileError, ReadExternalResourceFileResponse, RecordReadData, RecordReadError, RecordReadResponse, RemoveEnvironmentFromProjectData, RemoveEnvironmentFromProjectError, RemoveEnvironmentFromProjectResponse, RemoveFromProjectData, RemoveFromProjectError, RemoveFromProjectResponse, RevokeAccessData, RevokeAccessError, RevokeAccessResponse, SearchResourcesData, SearchResourcesError, SearchResourcesResponse, UpdateConversationData, UpdateConversationError, UpdateConversationResponse, UpdateEnvironmentData, UpdateEnvironmentError, UpdateEnvironmentResponse, UpdateExternalResourceData, UpdateExternalResourceError, UpdateExternalResourceResponse, UpdateResourceData, UpdateResourceError, UpdateResourceResponse } from '../types.gen';

/**
 * Check the caller's access to one resource, for a service that must decide before it serves them.
 */
export const evaluateAccessMutation = (options?: Partial<Options<EvaluateAccessData>>): UseMutationOptions<EvaluateAccessResponse, EvaluateAccessError, Options<EvaluateAccessData>> => {
    const mutationOptions: UseMutationOptions<EvaluateAccessResponse, EvaluateAccessError, Options<EvaluateAccessData>> = {
        mutationFn: async (fnOptions) => {
            const { data } = await evaluateAccess({
                ...options,
                ...fnOptions,
                throwOnError: true
            });
            return data;
        }
    };
    return mutationOptions;
};

export type QueryKey<TOptions extends Options> = [
    Pick<TOptions, 'baseUrl' | 'body' | 'headers' | 'path' | 'query'> & {
        _id: string;
        _infinite?: boolean;
        tags?: ReadonlyArray<string>;
    }
];

const createQueryKey = <TOptions extends Options>(id: string, options?: TOptions, infinite?: boolean, tags?: ReadonlyArray<string>): [
    QueryKey<TOptions>[0]
] => {
    const params: QueryKey<TOptions>[0] = { _id: id, baseUrl: options?.baseUrl || (options?.client ?? client).getConfig().baseUrl } as QueryKey<TOptions>[0];
    if (infinite) {
        params._infinite = infinite;
    }
    if (tags) {
        params.tags = tags;
    }
    if (options?.body) {
        params.body = options.body;
    }
    if (options?.headers) {
        params.headers = options.headers;
    }
    if (options?.path) {
        params.path = options.path;
    }
    if (options?.query) {
        params.query = options.query;
    }
    return [params];
};

export const listConversationsQueryKey = (options?: Options<ListConversationsData>) => createQueryKey('listConversations', options);

/**
 * List the conversations the caller may read, the one with the newest activity first.
 */
export const listConversationsOptions = (options?: Options<ListConversationsData>) => queryOptions<ListConversationsResponse, ListConversationsError, ListConversationsResponse, ReturnType<typeof listConversationsQueryKey>>({
    queryFn: async ({ queryKey, signal }) => {
        const { data } = await listConversations({
            ...options,
            ...queryKey[0],
            signal,
            throwOnError: true
        });
        return data;
    },
    queryKey: listConversationsQueryKey(options)
});

const createInfiniteParams = <K extends Pick<QueryKey<Options>[0], 'body' | 'headers' | 'path' | 'query'>>(queryKey: QueryKey<Options>, page: K) => {
    const params = { ...queryKey[0] };
    if (page.body) {
        params.body = {
            ...queryKey[0].body as any,
            ...page.body as any
        };
    }
    if (page.headers) {
        params.headers = {
            ...queryKey[0].headers,
            ...page.headers
        };
    }
    if (page.path) {
        params.path = {
            ...queryKey[0].path as any,
            ...page.path as any
        };
    }
    if (page.query) {
        params.query = {
            ...queryKey[0].query as any,
            ...page.query as any
        };
    }
    return params as unknown as typeof page;
};

export const listConversationsInfiniteQueryKey = (options?: Options<ListConversationsData>): QueryKey<Options<ListConversationsData>> => createQueryKey('listConversations', options, true);

/**
 * List the conversations the caller may read, the one with the newest activity first.
 */
export const listConversationsInfiniteOptions = (options?: Options<ListConversationsData>) => {
    const opts = infiniteQueryOptions<ListConversationsResponse, ListConversationsError, InfiniteData<ListConversationsResponse>, QueryKey<Options<ListConversationsData>>, string | Pick<QueryKey<Options<ListConversationsData>>[0], 'body' | 'headers' | 'path' | 'query'>>(
    // @ts-ignore
    {
        queryFn: async ({ pageParam, queryKey, signal }) => {
            // @ts-ignore
            const page: Pick<QueryKey<Options<ListConversationsData>>[0], 'body' | 'headers' | 'path' | 'query'> = typeof pageParam === 'object' ? pageParam : {
                query: {
                    cursor: pageParam
                }
            };
            const params = createInfiniteParams(queryKey, page);
            const { data } = await listConversations({
                ...options,
                ...params,
                signal,
                throwOnError: true
            });
            return data;
        },
        queryKey: listConversationsInfiniteQueryKey(options)
    });
    return opts as Omit<typeof opts, 'initialData'>;
};

/**
 * Start a conversation, which the caller owns.
 */
export const createConversationMutation = (options?: Partial<Options<CreateConversationData>>): UseMutationOptions<CreateConversationResponse, CreateConversationError, Options<CreateConversationData>> => {
    const mutationOptions: UseMutationOptions<CreateConversationResponse, CreateConversationError, Options<CreateConversationData>> = {
        mutationFn: async (fnOptions) => {
            const { data } = await createConversation({
                ...options,
                ...fnOptions,
                throwOnError: true
            });
            return data;
        }
    };
    return mutationOptions;
};

/**
 * Delete a conversation, with its messages.
 */
export const deleteConversationMutation = (options?: Partial<Options<DeleteConversationData>>): UseMutationOptions<DeleteConversationResponse, DeleteConversationError, Options<DeleteConversationData>> => {
    const mutationOptions: UseMutationOptions<DeleteConversationResponse, DeleteConversationError, Options<DeleteConversationData>> = {
        mutationFn: async (fnOptions) => {
            const { data } = await deleteConversation({
                ...options,
                ...fnOptions,
                throwOnError: true
            });
            return data;
        }
    };
    return mutationOptions;
};

export const getConversationQueryKey = (options: Options<GetConversationData>) => createQueryKey('getConversation', options);

/**
 * Read one conversation.
 */
export const getConversationOptions = (options: Options<GetConversationData>) => queryOptions<GetConversationResponse, GetConversationError, GetConversationResponse, ReturnType<typeof getConversationQueryKey>>({
    queryFn: async ({ queryKey, signal }) => {
        const { data } = await getConversation({
            ...options,
            ...queryKey[0],
            signal,
            throwOnError: true
        });
        return data;
    },
    queryKey: getConversationQueryKey(options)
});

/**
 * Change a conversation: its name, its description, whether it is public, the workflow it is about.
 */
export const updateConversationMutation = (options?: Partial<Options<UpdateConversationData>>): UseMutationOptions<UpdateConversationResponse, UpdateConversationError, Options<UpdateConversationData>> => {
    const mutationOptions: UseMutationOptions<UpdateConversationResponse, UpdateConversationError, Options<UpdateConversationData>> = {
        mutationFn: async (fnOptions) => {
            const { data } = await updateConversation({
                ...options,
                ...fnOptions,
                throwOnError: true
            });
            return data;
        }
    };
    return mutationOptions;
};

export const listMessagesQueryKey = (options: Options<ListMessagesData>) => createQueryKey('listMessages', options);

/**
 * Read the messages of a conversation, in their order.
 */
export const listMessagesOptions = (options: Options<ListMessagesData>) => queryOptions<ListMessagesResponse, ListMessagesError, ListMessagesResponse, ReturnType<typeof listMessagesQueryKey>>({
    queryFn: async ({ queryKey, signal }) => {
        const { data } = await listMessages({
            ...options,
            ...queryKey[0],
            signal,
            throwOnError: true
        });
        return data;
    },
    queryKey: listMessagesQueryKey(options)
});

export const listMessagesInfiniteQueryKey = (options: Options<ListMessagesData>): QueryKey<Options<ListMessagesData>> => createQueryKey('listMessages', options, true);

/**
 * Read the messages of a conversation, in their order.
 */
export const listMessagesInfiniteOptions = (options: Options<ListMessagesData>) => {
    const opts = infiniteQueryOptions<ListMessagesResponse, ListMessagesError, InfiniteData<ListMessagesResponse>, QueryKey<Options<ListMessagesData>>, number | Pick<QueryKey<Options<ListMessagesData>>[0], 'body' | 'headers' | 'path' | 'query'>>(
    // @ts-ignore
    {
        queryFn: async ({ pageParam, queryKey, signal }) => {
            // @ts-ignore
            const page: Pick<QueryKey<Options<ListMessagesData>>[0], 'body' | 'headers' | 'path' | 'query'> = typeof pageParam === 'object' ? pageParam : {
                query: {
                    after: pageParam
                }
            };
            const params = createInfiniteParams(queryKey, page);
            const { data } = await listMessages({
                ...options,
                ...params,
                signal,
                throwOnError: true
            });
            return data;
        },
        queryKey: listMessagesInfiniteQueryKey(options)
    });
    return opts as Omit<typeof opts, 'initialData'>;
};

/**
 * Append messages to a conversation. The answer holds only the messages appended, as they were stored.
 */
export const appendMessagesMutation = (options?: Partial<Options<AppendMessagesData>>): UseMutationOptions<AppendMessagesResponse, AppendMessagesError, Options<AppendMessagesData>> => {
    const mutationOptions: UseMutationOptions<AppendMessagesResponse, AppendMessagesError, Options<AppendMessagesData>> = {
        mutationFn: async (fnOptions) => {
            const { data } = await appendMessages({
                ...options,
                ...fnOptions,
                throwOnError: true
            });
            return data;
        }
    };
    return mutationOptions;
};

/**
 * Record that a conversation read a resource.
 */
export const recordReadMutation = (options?: Partial<Options<RecordReadData>>): UseMutationOptions<RecordReadResponse, RecordReadError, Options<RecordReadData>> => {
    const mutationOptions: UseMutationOptions<RecordReadResponse, RecordReadError, Options<RecordReadData>> = {
        mutationFn: async (fnOptions) => {
            const { data } = await recordRead({
                ...options,
                ...fnOptions,
                throwOnError: true
            });
            return data;
        }
    };
    return mutationOptions;
};

export const getConversationResourcesQueryKey = (options: Options<GetConversationResourcesData>) => createQueryKey('getConversationResources', options);

/**
 * Read what a conversation made and what it read.
 */
export const getConversationResourcesOptions = (options: Options<GetConversationResourcesData>) => queryOptions<GetConversationResourcesResponse, GetConversationResourcesError, GetConversationResourcesResponse, ReturnType<typeof getConversationResourcesQueryKey>>({
    queryFn: async ({ queryKey, signal }) => {
        const { data } = await getConversationResources({
            ...options,
            ...queryKey[0],
            signal,
            throwOnError: true
        });
        return data;
    },
    queryKey: getConversationResourcesQueryKey(options)
});

export const listEnvironmentsQueryKey = (options?: Options<ListEnvironmentsData>) => createQueryKey('listEnvironments', options);

/**
 * List the resources of this kind that the caller may read, newest first.
 */
export const listEnvironmentsOptions = (options?: Options<ListEnvironmentsData>) => queryOptions<ListEnvironmentsResponse, ListEnvironmentsError, ListEnvironmentsResponse, ReturnType<typeof listEnvironmentsQueryKey>>({
    queryFn: async ({ queryKey, signal }) => {
        const { data } = await listEnvironments({
            ...options,
            ...queryKey[0],
            signal,
            throwOnError: true
        });
        return data;
    },
    queryKey: listEnvironmentsQueryKey(options)
});

export const listEnvironmentsInfiniteQueryKey = (options?: Options<ListEnvironmentsData>): QueryKey<Options<ListEnvironmentsData>> => createQueryKey('listEnvironments', options, true);

/**
 * List the resources of this kind that the caller may read, newest first.
 */
export const listEnvironmentsInfiniteOptions = (options?: Options<ListEnvironmentsData>) => {
    const opts = infiniteQueryOptions<ListEnvironmentsResponse, ListEnvironmentsError, InfiniteData<ListEnvironmentsResponse>, QueryKey<Options<ListEnvironmentsData>>, string | Pick<QueryKey<Options<ListEnvironmentsData>>[0], 'body' | 'headers' | 'path' | 'query'>>(
    // @ts-ignore
    {
        queryFn: async ({ pageParam, queryKey, signal }) => {
            // @ts-ignore
            const page: Pick<QueryKey<Options<ListEnvironmentsData>>[0], 'body' | 'headers' | 'path' | 'query'> = typeof pageParam === 'object' ? pageParam : {
                query: {
                    cursor: pageParam
                }
            };
            const params = createInfiniteParams(queryKey, page);
            const { data } = await listEnvironments({
                ...options,
                ...params,
                signal,
                throwOnError: true
            });
            return data;
        },
        queryKey: listEnvironmentsInfiniteQueryKey(options)
    });
    return opts as Omit<typeof opts, 'initialData'>;
};

/**
 * Make a resource of this kind, which the caller owns.
 */
export const createEnvironmentMutation = (options?: Partial<Options<CreateEnvironmentData>>): UseMutationOptions<CreateEnvironmentResponse, CreateEnvironmentError, Options<CreateEnvironmentData>> => {
    const mutationOptions: UseMutationOptions<CreateEnvironmentResponse, CreateEnvironmentError, Options<CreateEnvironmentData>> = {
        mutationFn: async (fnOptions) => {
            const { data } = await createEnvironment({
                ...options,
                ...fnOptions,
                throwOnError: true
            });
            return data;
        }
    };
    return mutationOptions;
};

/**
 * Delete a resource of this kind.
 */
export const deleteEnvironmentMutation = (options?: Partial<Options<DeleteEnvironmentData>>): UseMutationOptions<DeleteEnvironmentResponse, DeleteEnvironmentError, Options<DeleteEnvironmentData>> => {
    const mutationOptions: UseMutationOptions<DeleteEnvironmentResponse, DeleteEnvironmentError, Options<DeleteEnvironmentData>> = {
        mutationFn: async (fnOptions) => {
            const { data } = await deleteEnvironment({
                ...options,
                ...fnOptions,
                throwOnError: true
            });
            return data;
        }
    };
    return mutationOptions;
};

export const getEnvironmentQueryKey = (options: Options<GetEnvironmentData>) => createQueryKey('getEnvironment', options);

/**
 * Read one resource of this kind. Not found when the rid is of another kind.
 */
export const getEnvironmentOptions = (options: Options<GetEnvironmentData>) => queryOptions<GetEnvironmentResponse, GetEnvironmentError, GetEnvironmentResponse, ReturnType<typeof getEnvironmentQueryKey>>({
    queryFn: async ({ queryKey, signal }) => {
        const { data } = await getEnvironment({
            ...options,
            ...queryKey[0],
            signal,
            throwOnError: true
        });
        return data;
    },
    queryKey: getEnvironmentQueryKey(options)
});

/**
 * Change what every kind has in common: the name, the description, whether it is public.
 */
export const updateEnvironmentMutation = (options?: Partial<Options<UpdateEnvironmentData>>): UseMutationOptions<UpdateEnvironmentResponse, UpdateEnvironmentError, Options<UpdateEnvironmentData>> => {
    const mutationOptions: UseMutationOptions<UpdateEnvironmentResponse, UpdateEnvironmentError, Options<UpdateEnvironmentData>> = {
        mutationFn: async (fnOptions) => {
            const { data } = await updateEnvironment({
                ...options,
                ...fnOptions,
                throwOnError: true
            });
            return data;
        }
    };
    return mutationOptions;
};

/**
 * Take a resource out of the project it is in, so it is in none. Its owner's to do.
 */
export const removeEnvironmentFromProjectMutation = (options?: Partial<Options<RemoveEnvironmentFromProjectData>>): UseMutationOptions<RemoveEnvironmentFromProjectResponse, RemoveEnvironmentFromProjectError, Options<RemoveEnvironmentFromProjectData>> => {
    const mutationOptions: UseMutationOptions<RemoveEnvironmentFromProjectResponse, RemoveEnvironmentFromProjectError, Options<RemoveEnvironmentFromProjectData>> = {
        mutationFn: async (fnOptions) => {
            const { data } = await removeEnvironmentFromProject({
                ...options,
                ...fnOptions,
                throwOnError: true
            });
            return data;
        }
    };
    return mutationOptions;
};

/**
 * Put a resource into a project, out of the one it was in. Its owner's to do, who must be able to write in the project.
 */
export const moveEnvironmentToProjectMutation = (options?: Partial<Options<MoveEnvironmentToProjectData>>): UseMutationOptions<MoveEnvironmentToProjectResponse, MoveEnvironmentToProjectError, Options<MoveEnvironmentToProjectData>> => {
    const mutationOptions: UseMutationOptions<MoveEnvironmentToProjectResponse, MoveEnvironmentToProjectError, Options<MoveEnvironmentToProjectData>> = {
        mutationFn: async (fnOptions) => {
            const { data } = await moveEnvironmentToProject({
                ...options,
                ...fnOptions,
                throwOnError: true
            });
            return data;
        }
    };
    return mutationOptions;
};

export const listEnvironmentVersionsQueryKey = (options: Options<ListEnvironmentVersionsData>) => createQueryKey('listEnvironmentVersions', options);

/**
 * List the versions of a resource, newest first.
 */
export const listEnvironmentVersionsOptions = (options: Options<ListEnvironmentVersionsData>) => queryOptions<ListEnvironmentVersionsResponse, ListEnvironmentVersionsError, ListEnvironmentVersionsResponse, ReturnType<typeof listEnvironmentVersionsQueryKey>>({
    queryFn: async ({ queryKey, signal }) => {
        const { data } = await listEnvironmentVersions({
            ...options,
            ...queryKey[0],
            signal,
            throwOnError: true
        });
        return data;
    },
    queryKey: listEnvironmentVersionsQueryKey(options)
});

/**
 * Make a new version of a resource, numbered one more than its newest.
 */
export const createEnvironmentVersionMutation = (options?: Partial<Options<CreateEnvironmentVersionData>>): UseMutationOptions<CreateEnvironmentVersionResponse, CreateEnvironmentVersionError, Options<CreateEnvironmentVersionData>> => {
    const mutationOptions: UseMutationOptions<CreateEnvironmentVersionResponse, CreateEnvironmentVersionError, Options<CreateEnvironmentVersionData>> = {
        mutationFn: async (fnOptions) => {
            const { data } = await createEnvironmentVersion({
                ...options,
                ...fnOptions,
                throwOnError: true
            });
            return data;
        }
    };
    return mutationOptions;
};

export const getEnvironmentVersionQueryKey = (options: Options<GetEnvironmentVersionData>) => createQueryKey('getEnvironmentVersion', options);

/**
 * Read one version of a resource.
 */
export const getEnvironmentVersionOptions = (options: Options<GetEnvironmentVersionData>) => queryOptions<GetEnvironmentVersionResponse, GetEnvironmentVersionError, GetEnvironmentVersionResponse, ReturnType<typeof getEnvironmentVersionQueryKey>>({
    queryFn: async ({ queryKey, signal }) => {
        const { data } = await getEnvironmentVersion({
            ...options,
            ...queryKey[0],
            signal,
            throwOnError: true
        });
        return data;
    },
    queryKey: getEnvironmentVersionQueryKey(options)
});

export const listExternalResourcesQueryKey = (options?: Options<ListExternalResourcesData>) => createQueryKey('listExternalResources', options);

/**
 * List the external resources the caller may read.
 */
export const listExternalResourcesOptions = (options?: Options<ListExternalResourcesData>) => queryOptions<ListExternalResourcesResponse, ListExternalResourcesError, ListExternalResourcesResponse, ReturnType<typeof listExternalResourcesQueryKey>>({
    queryFn: async ({ queryKey, signal }) => {
        const { data } = await listExternalResources({
            ...options,
            ...queryKey[0],
            signal,
            throwOnError: true
        });
        return data;
    },
    queryKey: listExternalResourcesQueryKey(options)
});

export const listExternalResourcesInfiniteQueryKey = (options?: Options<ListExternalResourcesData>): QueryKey<Options<ListExternalResourcesData>> => createQueryKey('listExternalResources', options, true);

/**
 * List the external resources the caller may read.
 */
export const listExternalResourcesInfiniteOptions = (options?: Options<ListExternalResourcesData>) => {
    const opts = infiniteQueryOptions<ListExternalResourcesResponse, ListExternalResourcesError, InfiniteData<ListExternalResourcesResponse>, QueryKey<Options<ListExternalResourcesData>>, string | Pick<QueryKey<Options<ListExternalResourcesData>>[0], 'body' | 'headers' | 'path' | 'query'>>(
    // @ts-ignore
    {
        queryFn: async ({ pageParam, queryKey, signal }) => {
            // @ts-ignore
            const page: Pick<QueryKey<Options<ListExternalResourcesData>>[0], 'body' | 'headers' | 'path' | 'query'> = typeof pageParam === 'object' ? pageParam : {
                query: {
                    cursor: pageParam
                }
            };
            const params = createInfiniteParams(queryKey, page);
            const { data } = await listExternalResources({
                ...options,
                ...params,
                signal,
                throwOnError: true
            });
            return data;
        },
        queryKey: listExternalResourcesInfiniteQueryKey(options)
    });
    return opts as Omit<typeof opts, 'initialData'>;
};

/**
 * Add an external resource, which the caller owns, by its address, pinned at the revision it is at now. Adding one the caller already added gives that one back as it is.
 */
export const addExternalResourceMutation = (options?: Partial<Options<AddExternalResourceData>>): UseMutationOptions<AddExternalResourceResponse, AddExternalResourceError, Options<AddExternalResourceData>> => {
    const mutationOptions: UseMutationOptions<AddExternalResourceResponse, AddExternalResourceError, Options<AddExternalResourceData>> = {
        mutationFn: async (fnOptions) => {
            const { data } = await addExternalResource({
                ...options,
                ...fnOptions,
                throwOnError: true
            });
            return data;
        }
    };
    return mutationOptions;
};

/**
 * Delete an external resource: what Texera keeps of it. The resource itself stays where it is kept.
 */
export const deleteExternalResourceMutation = (options?: Partial<Options<DeleteExternalResourceData>>): UseMutationOptions<DeleteExternalResourceResponse, DeleteExternalResourceError, Options<DeleteExternalResourceData>> => {
    const mutationOptions: UseMutationOptions<DeleteExternalResourceResponse, DeleteExternalResourceError, Options<DeleteExternalResourceData>> = {
        mutationFn: async (fnOptions) => {
            const { data } = await deleteExternalResource({
                ...options,
                ...fnOptions,
                throwOnError: true
            });
            return data;
        }
    };
    return mutationOptions;
};

export const getExternalResourceQueryKey = (options: Options<GetExternalResourceData>) => createQueryKey('getExternalResource', options);

/**
 * Read one external resource.
 */
export const getExternalResourceOptions = (options: Options<GetExternalResourceData>) => queryOptions<GetExternalResourceResponse, GetExternalResourceError, GetExternalResourceResponse, ReturnType<typeof getExternalResourceQueryKey>>({
    queryFn: async ({ queryKey, signal }) => {
        const { data } = await getExternalResource({
            ...options,
            ...queryKey[0],
            signal,
            throwOnError: true
        });
        return data;
    },
    queryKey: getExternalResourceQueryKey(options)
});

/**
 * Change what every kind has in common: the name, the description, whether it is public.
 */
export const updateExternalResourceMutation = (options?: Partial<Options<UpdateExternalResourceData>>): UseMutationOptions<UpdateExternalResourceResponse, UpdateExternalResourceError, Options<UpdateExternalResourceData>> => {
    const mutationOptions: UseMutationOptions<UpdateExternalResourceResponse, UpdateExternalResourceError, Options<UpdateExternalResourceData>> = {
        mutationFn: async (fnOptions) => {
            const { data } = await updateExternalResource({
                ...options,
                ...fnOptions,
                throwOnError: true
            });
            return data;
        }
    };
    return mutationOptions;
};

export const readExternalResourceFileQueryKey = (options: Options<ReadExternalResourceFileData>) => createQueryKey('readExternalResourceFile', options);

/**
 * Read one file of an external resource at its revision.
 */
export const readExternalResourceFileOptions = (options: Options<ReadExternalResourceFileData>) => queryOptions<ReadExternalResourceFileResponse, ReadExternalResourceFileError, ReadExternalResourceFileResponse, ReturnType<typeof readExternalResourceFileQueryKey>>({
    queryFn: async ({ queryKey, signal }) => {
        const { data } = await readExternalResourceFile({
            ...options,
            ...queryKey[0],
            signal,
            throwOnError: true
        });
        return data;
    },
    queryKey: readExternalResourceFileQueryKey(options)
});

export const listExternalResourceFilesQueryKey = (options: Options<ListExternalResourceFilesData>) => createQueryKey('listExternalResourceFiles', options);

/**
 * List the files of an external resource at its revision.
 */
export const listExternalResourceFilesOptions = (options: Options<ListExternalResourceFilesData>) => queryOptions<ListExternalResourceFilesResponse, ListExternalResourceFilesError, ListExternalResourceFilesResponse, ReturnType<typeof listExternalResourceFilesQueryKey>>({
    queryFn: async ({ queryKey, signal }) => {
        const { data } = await listExternalResourceFiles({
            ...options,
            ...queryKey[0],
            signal,
            throwOnError: true
        });
        return data;
    },
    queryKey: listExternalResourceFilesQueryKey(options)
});

export const listProjectsQueryKey = (options?: Options<ListProjectsData>) => createQueryKey('listProjects', options);

/**
 * List the projects the caller may read, newest first.
 */
export const listProjectsOptions = (options?: Options<ListProjectsData>) => queryOptions<ListProjectsResponse, ListProjectsError, ListProjectsResponse, ReturnType<typeof listProjectsQueryKey>>({
    queryFn: async ({ queryKey, signal }) => {
        const { data } = await listProjects({
            ...options,
            ...queryKey[0],
            signal,
            throwOnError: true
        });
        return data;
    },
    queryKey: listProjectsQueryKey(options)
});

export const listProjectsInfiniteQueryKey = (options?: Options<ListProjectsData>): QueryKey<Options<ListProjectsData>> => createQueryKey('listProjects', options, true);

/**
 * List the projects the caller may read, newest first.
 */
export const listProjectsInfiniteOptions = (options?: Options<ListProjectsData>) => {
    const opts = infiniteQueryOptions<ListProjectsResponse, ListProjectsError, InfiniteData<ListProjectsResponse>, QueryKey<Options<ListProjectsData>>, string | Pick<QueryKey<Options<ListProjectsData>>[0], 'body' | 'headers' | 'path' | 'query'>>(
    // @ts-ignore
    {
        queryFn: async ({ pageParam, queryKey, signal }) => {
            // @ts-ignore
            const page: Pick<QueryKey<Options<ListProjectsData>>[0], 'body' | 'headers' | 'path' | 'query'> = typeof pageParam === 'object' ? pageParam : {
                query: {
                    cursor: pageParam
                }
            };
            const params = createInfiniteParams(queryKey, page);
            const { data } = await listProjects({
                ...options,
                ...params,
                signal,
                throwOnError: true
            });
            return data;
        },
        queryKey: listProjectsInfiniteQueryKey(options)
    });
    return opts as Omit<typeof opts, 'initialData'>;
};

/**
 * Make a project, which the caller owns. A project is shared with named people only, never made public, and goes into no project.
 */
export const createProjectMutation = (options?: Partial<Options<CreateProjectData>>): UseMutationOptions<CreateProjectResponse, CreateProjectError, Options<CreateProjectData>> => {
    const mutationOptions: UseMutationOptions<CreateProjectResponse, CreateProjectError, Options<CreateProjectData>> = {
        mutationFn: async (fnOptions) => {
            const { data } = await createProject({
                ...options,
                ...fnOptions,
                throwOnError: true
            });
            return data;
        }
    };
    return mutationOptions;
};

export const searchResourcesQueryKey = (options?: Options<SearchResourcesData>) => createQueryKey('searchResources', options);

/**
 * Search the resources the caller may read, across kinds.
 */
export const searchResourcesOptions = (options?: Options<SearchResourcesData>) => queryOptions<SearchResourcesResponse, SearchResourcesError, SearchResourcesResponse, ReturnType<typeof searchResourcesQueryKey>>({
    queryFn: async ({ queryKey, signal }) => {
        const { data } = await searchResources({
            ...options,
            ...queryKey[0],
            signal,
            throwOnError: true
        });
        return data;
    },
    queryKey: searchResourcesQueryKey(options)
});

export const searchResourcesInfiniteQueryKey = (options?: Options<SearchResourcesData>): QueryKey<Options<SearchResourcesData>> => createQueryKey('searchResources', options, true);

/**
 * Search the resources the caller may read, across kinds.
 */
export const searchResourcesInfiniteOptions = (options?: Options<SearchResourcesData>) => {
    const opts = infiniteQueryOptions<SearchResourcesResponse, SearchResourcesError, InfiniteData<SearchResourcesResponse>, QueryKey<Options<SearchResourcesData>>, string | Pick<QueryKey<Options<SearchResourcesData>>[0], 'body' | 'headers' | 'path' | 'query'>>(
    // @ts-ignore
    {
        queryFn: async ({ pageParam, queryKey, signal }) => {
            // @ts-ignore
            const page: Pick<QueryKey<Options<SearchResourcesData>>[0], 'body' | 'headers' | 'path' | 'query'> = typeof pageParam === 'object' ? pageParam : {
                query: {
                    cursor: pageParam
                }
            };
            const params = createInfiniteParams(queryKey, page);
            const { data } = await searchResources({
                ...options,
                ...params,
                signal,
                throwOnError: true
            });
            return data;
        },
        queryKey: searchResourcesInfiniteQueryKey(options)
    });
    return opts as Omit<typeof opts, 'initialData'>;
};

export const getResourceQueryKey = (options: Options<GetResourceData>) => createQueryKey('getResource', options);

/**
 * Read one resource of any kind, by its rid alone.
 */
export const getResourceOptions = (options: Options<GetResourceData>) => queryOptions<GetResourceResponse, GetResourceError, GetResourceResponse, ReturnType<typeof getResourceQueryKey>>({
    queryFn: async ({ queryKey, signal }) => {
        const { data } = await getResource({
            ...options,
            ...queryKey[0],
            signal,
            throwOnError: true
        });
        return data;
    },
    queryKey: getResourceQueryKey(options)
});

export const getLineageQueryKey = (options: Options<GetLineageData>) => createQueryKey('getLineage', options);

/**
 * The lineage of a resource. For a workflow: its executed versions and its newest, what each reads and was made from, their executions and results. For a dataset, a model or a repository, only what came of it: the workflow versions that read it or were made from it, their executions, and the results of the operators that use it and of those after them.
 */
export const getLineageOptions = (options: Options<GetLineageData>) => queryOptions<GetLineageResponse, GetLineageError, GetLineageResponse, ReturnType<typeof getLineageQueryKey>>({
    queryFn: async ({ queryKey, signal }) => {
        const { data } = await getLineage({
            ...options,
            ...queryKey[0],
            signal,
            throwOnError: true
        });
        return data;
    },
    queryKey: getLineageQueryKey(options)
});

export const listSessionsQueryKey = (options?: Options<ListSessionsData>) => createQueryKey('listSessions', options);

/**
 * List the sessions the caller may read, newest first.
 */
export const listSessionsOptions = (options?: Options<ListSessionsData>) => queryOptions<ListSessionsResponse, ListSessionsError, ListSessionsResponse, ReturnType<typeof listSessionsQueryKey>>({
    queryFn: async ({ queryKey, signal }) => {
        const { data } = await listSessions({
            ...options,
            ...queryKey[0],
            signal,
            throwOnError: true
        });
        return data;
    },
    queryKey: listSessionsQueryKey(options)
});

export const listSessionsInfiniteQueryKey = (options?: Options<ListSessionsData>): QueryKey<Options<ListSessionsData>> => createQueryKey('listSessions', options, true);

/**
 * List the sessions the caller may read, newest first.
 */
export const listSessionsInfiniteOptions = (options?: Options<ListSessionsData>) => {
    const opts = infiniteQueryOptions<ListSessionsResponse, ListSessionsError, InfiniteData<ListSessionsResponse>, QueryKey<Options<ListSessionsData>>, string | Pick<QueryKey<Options<ListSessionsData>>[0], 'body' | 'headers' | 'path' | 'query'>>(
    // @ts-ignore
    {
        queryFn: async ({ pageParam, queryKey, signal }) => {
            // @ts-ignore
            const page: Pick<QueryKey<Options<ListSessionsData>>[0], 'body' | 'headers' | 'path' | 'query'> = typeof pageParam === 'object' ? pageParam : {
                query: {
                    cursor: pageParam
                }
            };
            const params = createInfiniteParams(queryKey, page);
            const { data } = await listSessions({
                ...options,
                ...params,
                signal,
                throwOnError: true
            });
            return data;
        },
        queryKey: listSessionsInfiniteQueryKey(options)
    });
    return opts as Omit<typeof opts, 'initialData'>;
};

/**
 * Make a session, which the caller owns, with an empty draft. It is private to the caller until they share it.
 */
export const createSessionMutation = (options?: Partial<Options<CreateSessionData>>): UseMutationOptions<CreateSessionResponse, CreateSessionError, Options<CreateSessionData>> => {
    const mutationOptions: UseMutationOptions<CreateSessionResponse, CreateSessionError, Options<CreateSessionData>> = {
        mutationFn: async (fnOptions) => {
            const { data } = await createSession({
                ...options,
                ...fnOptions,
                throwOnError: true
            });
            return data;
        }
    };
    return mutationOptions;
};

export const findUserQueryKey = (options: Options<FindUserData>) => createQueryKey('findUser', options);

/**
 * Find the user who has an email address. Not found when no user has it.
 */
export const findUserOptions = (options: Options<FindUserData>) => queryOptions<FindUserResponse, FindUserError, FindUserResponse, ReturnType<typeof findUserQueryKey>>({
    queryFn: async ({ queryKey, signal }) => {
        const { data } = await findUser({
            ...options,
            ...queryKey[0],
            signal,
            throwOnError: true
        });
        return data;
    },
    queryKey: findUserQueryKey(options)
});

export const getCurrentUserQueryKey = (options?: Options<GetCurrentUserData>) => createQueryKey('getCurrentUser', options);

/**
 * Read who the caller is.
 */
export const getCurrentUserOptions = (options?: Options<GetCurrentUserData>) => queryOptions<GetCurrentUserResponse, GetCurrentUserError, GetCurrentUserResponse, ReturnType<typeof getCurrentUserQueryKey>>({
    queryFn: async ({ queryKey, signal }) => {
        const { data } = await getCurrentUser({
            ...options,
            ...queryKey[0],
            signal,
            throwOnError: true
        });
        return data;
    },
    queryKey: getCurrentUserQueryKey(options)
});

/**
 * Execute a workflow as it stands on a computing unit, and wait a short while for the execution to end. The caller must be able to read the workflow and to use the unit.
 */
export const executeWorkflowMutation = (options?: Partial<Options<ExecuteWorkflowData>>): UseMutationOptions<ExecuteWorkflowResponse, ExecuteWorkflowError, Options<ExecuteWorkflowData>> => {
    const mutationOptions: UseMutationOptions<ExecuteWorkflowResponse, ExecuteWorkflowError, Options<ExecuteWorkflowData>> = {
        mutationFn: async (fnOptions) => {
            const { data } = await executeWorkflow({
                ...options,
                ...fnOptions,
                throwOnError: true
            });
            return data;
        }
    };
    return mutationOptions;
};

export const getExecutionQueryKey = (options: Options<GetExecutionData>) => createQueryKey('getExecution', options);

/**
 * Read an execution of a workflow as it stands, waiting a while for it to end where the request asks for that.
 */
export const getExecutionOptions = (options: Options<GetExecutionData>) => queryOptions<GetExecutionResponse, GetExecutionError, GetExecutionResponse, ReturnType<typeof getExecutionQueryKey>>({
    queryFn: async ({ queryKey, signal }) => {
        const { data } = await getExecution({
            ...options,
            ...queryKey[0],
            signal,
            throwOnError: true
        });
        return data;
    },
    queryKey: getExecutionQueryKey(options)
});

export const readExecutionResultQueryKey = (options: Options<ReadExecutionResultData>) => createQueryKey('readExecutionResult', options);

/**
 * Read a page of the result an operator kept in an execution. The caller must have started the execution, or be able to use the computing unit it was executed on.
 */
export const readExecutionResultOptions = (options: Options<ReadExecutionResultData>) => queryOptions<ReadExecutionResultResponse, ReadExecutionResultError, ReadExecutionResultResponse, ReturnType<typeof readExecutionResultQueryKey>>({
    queryFn: async ({ queryKey, signal }) => {
        const { data } = await readExecutionResult({
            ...options,
            ...queryKey[0],
            signal,
            throwOnError: true
        });
        return data;
    },
    queryKey: readExecutionResultQueryKey(options)
});

export const readExecutionResultInfiniteQueryKey = (options: Options<ReadExecutionResultData>): QueryKey<Options<ReadExecutionResultData>> => createQueryKey('readExecutionResult', options, true);

/**
 * Read a page of the result an operator kept in an execution. The caller must have started the execution, or be able to use the computing unit it was executed on.
 */
export const readExecutionResultInfiniteOptions = (options: Options<ReadExecutionResultData>) => {
    const opts = infiniteQueryOptions<ReadExecutionResultResponse, ReadExecutionResultError, InfiniteData<ReadExecutionResultResponse>, QueryKey<Options<ReadExecutionResultData>>, number | Pick<QueryKey<Options<ReadExecutionResultData>>[0], 'body' | 'headers' | 'path' | 'query'>>(
    // @ts-ignore
    {
        queryFn: async ({ pageParam, queryKey, signal }) => {
            // @ts-ignore
            const page: Pick<QueryKey<Options<ReadExecutionResultData>>[0], 'body' | 'headers' | 'path' | 'query'> = typeof pageParam === 'object' ? pageParam : {
                query: {
                    page: pageParam
                }
            };
            const params = createInfiniteParams(queryKey, page);
            const { data } = await readExecutionResult({
                ...options,
                ...params,
                signal,
                throwOnError: true
            });
            return data;
        },
        queryKey: readExecutionResultInfiniteQueryKey(options)
    });
    return opts as Omit<typeof opts, 'initialData'>;
};

export const listResourcesQueryKey = (options: Options<ListResourcesData>) => createQueryKey('listResources', options);

/**
 * List the resources of one kind that the caller may read.
 */
export const listResourcesOptions = (options: Options<ListResourcesData>) => queryOptions<ListResourcesResponse, ListResourcesError, ListResourcesResponse, ReturnType<typeof listResourcesQueryKey>>({
    queryFn: async ({ queryKey, signal }) => {
        const { data } = await listResources({
            ...options,
            ...queryKey[0],
            signal,
            throwOnError: true
        });
        return data;
    },
    queryKey: listResourcesQueryKey(options)
});

export const listResourcesInfiniteQueryKey = (options: Options<ListResourcesData>): QueryKey<Options<ListResourcesData>> => createQueryKey('listResources', options, true);

/**
 * List the resources of one kind that the caller may read.
 */
export const listResourcesInfiniteOptions = (options: Options<ListResourcesData>) => {
    const opts = infiniteQueryOptions<ListResourcesResponse, ListResourcesError, InfiniteData<ListResourcesResponse>, QueryKey<Options<ListResourcesData>>, string | Pick<QueryKey<Options<ListResourcesData>>[0], 'body' | 'headers' | 'path' | 'query'>>(
    // @ts-ignore
    {
        queryFn: async ({ pageParam, queryKey, signal }) => {
            // @ts-ignore
            const page: Pick<QueryKey<Options<ListResourcesData>>[0], 'body' | 'headers' | 'path' | 'query'> = typeof pageParam === 'object' ? pageParam : {
                query: {
                    cursor: pageParam
                }
            };
            const params = createInfiniteParams(queryKey, page);
            const { data } = await listResources({
                ...options,
                ...params,
                signal,
                throwOnError: true
            });
            return data;
        },
        queryKey: listResourcesInfiniteQueryKey(options)
    });
    return opts as Omit<typeof opts, 'initialData'>;
};

/**
 * Delete a resource.
 */
export const deleteResourceMutation = (options?: Partial<Options<DeleteResourceData>>): UseMutationOptions<DeleteResourceResponse, DeleteResourceError, Options<DeleteResourceData>> => {
    const mutationOptions: UseMutationOptions<DeleteResourceResponse, DeleteResourceError, Options<DeleteResourceData>> = {
        mutationFn: async (fnOptions) => {
            const { data } = await deleteResource({
                ...options,
                ...fnOptions,
                throwOnError: true
            });
            return data;
        }
    };
    return mutationOptions;
};

export const getResourceOfKindQueryKey = (options: Options<GetResourceOfKindData>) => createQueryKey('getResourceOfKind', options);

/**
 * Read one resource under its kind. Not found when the rid is of another kind.
 */
export const getResourceOfKindOptions = (options: Options<GetResourceOfKindData>) => queryOptions<GetResourceOfKindResponse, GetResourceOfKindError, GetResourceOfKindResponse, ReturnType<typeof getResourceOfKindQueryKey>>({
    queryFn: async ({ queryKey, signal }) => {
        const { data } = await getResourceOfKind({
            ...options,
            ...queryKey[0],
            signal,
            throwOnError: true
        });
        return data;
    },
    queryKey: getResourceOfKindQueryKey(options)
});

/**
 * Change what every kind has in common: the name, the description, whether it is public.
 */
export const updateResourceMutation = (options?: Partial<Options<UpdateResourceData>>): UseMutationOptions<UpdateResourceResponse, UpdateResourceError, Options<UpdateResourceData>> => {
    const mutationOptions: UseMutationOptions<UpdateResourceResponse, UpdateResourceError, Options<UpdateResourceData>> = {
        mutationFn: async (fnOptions) => {
            const { data } = await updateResource({
                ...options,
                ...fnOptions,
                throwOnError: true
            });
            return data;
        }
    };
    return mutationOptions;
};

export const listAccessQueryKey = (options: Options<ListAccessData>) => createQueryKey('listAccess', options);

/**
 * Read who a resource is shared with.
 */
export const listAccessOptions = (options: Options<ListAccessData>) => queryOptions<ListAccessResponse, ListAccessError, ListAccessResponse, ReturnType<typeof listAccessQueryKey>>({
    queryFn: async ({ queryKey, signal }) => {
        const { data } = await listAccess({
            ...options,
            ...queryKey[0],
            signal,
            throwOnError: true
        });
        return data;
    },
    queryKey: listAccessQueryKey(options)
});

/**
 * Stop sharing a resource with a user. Write to take back someone else's access; read is enough to give up your own.
 */
export const revokeAccessMutation = (options?: Partial<Options<RevokeAccessData>>): UseMutationOptions<RevokeAccessResponse, RevokeAccessError, Options<RevokeAccessData>> => {
    const mutationOptions: UseMutationOptions<RevokeAccessResponse, RevokeAccessError, Options<RevokeAccessData>> = {
        mutationFn: async (fnOptions) => {
            const { data } = await revokeAccess({
                ...options,
                ...fnOptions,
                throwOnError: true
            });
            return data;
        }
    };
    return mutationOptions;
};

/**
 * Share a resource with a user, or change what they were given.
 */
export const grantAccessMutation = (options?: Partial<Options<GrantAccessData>>): UseMutationOptions<GrantAccessResponse, GrantAccessError, Options<GrantAccessData>> => {
    const mutationOptions: UseMutationOptions<GrantAccessResponse, GrantAccessError, Options<GrantAccessData>> = {
        mutationFn: async (fnOptions) => {
            const { data } = await grantAccess({
                ...options,
                ...fnOptions,
                throwOnError: true
            });
            return data;
        }
    };
    return mutationOptions;
};

/**
 * Take a resource out of the project it is in, so it is in none. Its owner's to do.
 */
export const removeFromProjectMutation = (options?: Partial<Options<RemoveFromProjectData>>): UseMutationOptions<RemoveFromProjectResponse, RemoveFromProjectError, Options<RemoveFromProjectData>> => {
    const mutationOptions: UseMutationOptions<RemoveFromProjectResponse, RemoveFromProjectError, Options<RemoveFromProjectData>> = {
        mutationFn: async (fnOptions) => {
            const { data } = await removeFromProject({
                ...options,
                ...fnOptions,
                throwOnError: true
            });
            return data;
        }
    };
    return mutationOptions;
};

/**
 * Put a resource into a project, out of the one it was in. Its owner's to do, who must be able to write in the project. A project goes into no project.
 */
export const moveToProjectMutation = (options?: Partial<Options<MoveToProjectData>>): UseMutationOptions<MoveToProjectResponse, MoveToProjectError, Options<MoveToProjectData>> => {
    const mutationOptions: UseMutationOptions<MoveToProjectResponse, MoveToProjectError, Options<MoveToProjectData>> = {
        mutationFn: async (fnOptions) => {
            const { data } = await moveToProject({
                ...options,
                ...fnOptions,
                throwOnError: true
            });
            return data;
        }
    };
    return mutationOptions;
};

export const listVersionsQueryKey = (options: Options<ListVersionsData>) => createQueryKey('listVersions', options);

/**
 * List the versions of a resource, newest first. A resource of a kind that keeps no versions has none.
 */
export const listVersionsOptions = (options: Options<ListVersionsData>) => queryOptions<ListVersionsResponse, ListVersionsError, ListVersionsResponse, ReturnType<typeof listVersionsQueryKey>>({
    queryFn: async ({ queryKey, signal }) => {
        const { data } = await listVersions({
            ...options,
            ...queryKey[0],
            signal,
            throwOnError: true
        });
        return data;
    },
    queryKey: listVersionsQueryKey(options)
});

export const getVersionQueryKey = (options: Options<GetVersionData>) => createQueryKey('getVersion', options);

/**
 * Read one version of a resource.
 */
export const getVersionOptions = (options: Options<GetVersionData>) => queryOptions<GetVersionResponse, GetVersionError, GetVersionResponse, ReturnType<typeof getVersionQueryKey>>({
    queryFn: async ({ queryKey, signal }) => {
        const { data } = await getVersion({
            ...options,
            ...queryKey[0],
            signal,
            throwOnError: true
        });
        return data;
    },
    queryKey: getVersionQueryKey(options)
});
