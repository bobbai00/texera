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

import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { cn } from "cn";
import { CopyPlusIcon, HeartIcon } from "lucide-react";
import type { ReactNode } from "react";
import { ErrorAlert } from "@/components/feedback/error-alert";
import { PageHeader } from "@/components/layout/page";
import { SignInLink } from "@/components/layout/sign-in-link";
import { resourceListKey } from "@/components/resource/api";
import { resourceKinds } from "@/components/resource/kinds";
import { likedQuery, receptionKey, receptionQuery, setLiked } from "@/components/resource/reception";
import { VisibilityBadge } from "@/components/resource/resource-badges";
import { workingProjectQuery } from "@/components/resource/working-project";
import { Button } from "@/components/ui/button";
import type { Reader } from "@/lib/sign-in";
import type { OperatorMetadata } from "@/lib/workflow/operator-schema";
import { cloneWorkflow, type Workflow } from "../api";
import type { ResourcesShown } from "./resources-shown";
import { WorkflowView } from "./workflow-view";

export interface PublicWorkflowPageProps {
  /** The public copy of a public workflow. */
  workflow: Workflow;
  metadata: OperatorMetadata;
  /** Who reads it: a user may like the workflow and copy it, and a guest is offered to sign in. */
  reader: Reader;
  /** The workflow was copied into a new one of the user's, which is theirs to open. */
  onCloned: (workflowId: number) => void;
  /** The workflow's canvas, from the feature that draws it. */
  graph: (shown: ResourcesShown) => ReactNode;
}

/**
 * A public workflow as whoever it is not shared with sees it, signed in or not: what it is, how it was received, the
 * way to like it and to copy it, and its canvas to look at. Its owner and the people it is shared with have its
 * editor at the same address.
 */
export function PublicWorkflowPage({ workflow, metadata, reader, onCloned, graph }: PublicWorkflowPageProps) {
  const queryClient = useQueryClient();
  const kind = resourceKinds.workflow;
  const ref = { kind: "workflow" as const, id: workflow.id };
  const user = reader === "user";
  const { data: reception } = useQuery(receptionQuery("workflow", [workflow.id]));
  const { data: liked } = useQuery({ ...likedQuery(ref), enabled: user });
  const received = reception?.[workflow.id];
  const forgetReception = () => queryClient.invalidateQueries({ queryKey: receptionKey("workflow") });
  const like = useMutation({
    mutationFn: (to: boolean) => setLiked(ref, to),
    onSettled: () =>
      Promise.all([queryClient.invalidateQueries({ queryKey: likedQuery(ref).queryKey }), forgetReception()]),
  });
  // A user's copy goes into the project they work in.
  const { data: working } = useQuery({ ...workingProjectQuery(), enabled: user });
  const clone = useMutation({
    mutationFn: () => cloneWorkflow(workflow.id, working?.id),
    // The copy is one more of the user's workflows, and one more copy made of this one.
    onSuccess: async copyId => {
      await Promise.all([queryClient.invalidateQueries({ queryKey: resourceListKey("workflow") }), forgetReception()]);
      onCloned(copyId);
    },
  });

  return (
    <div className="flex flex-col gap-6 py-4">
      <PageHeader
        parents={[{ label: kind.plural, page: kind.listPage }]}
        title={workflow.name}
        icon={kind.icon}
        badges={<VisibilityBadge resource={{ isPublic: true }} />}
        description={workflow.description}
        meta="The public copy, as its owner shows it to everyone."
        actions={
          user ? (
            <>
              <Button
                variant="outline"
                aria-pressed={liked === true}
                disabled={liked === undefined || like.isPending}
                onClick={() => like.mutate(!liked)}>
                <HeartIcon className={cn(liked && "fill-destructive text-destructive")} />
                {liked ? "Liked" : "Like"}
                {received && <span className="text-muted-foreground tabular-nums">{received.likes}</span>}
              </Button>
              <Button
                disabled={clone.isPending}
                onClick={() => clone.mutate()}>
                <CopyPlusIcon />
                Make a copy
              </Button>
            </>
          ) : (
            <Button asChild>
              <SignInLink>Sign in to make a copy</SignInLink>
            </Button>
          )
        }
      />
      <ErrorAlert error={like.error ?? clone.error} />
      <div className="flex h-[70vh] min-h-0">
        <WorkflowView
          content={workflow.content}
          metadata={metadata}
          reader={reader}
          graph={graph}
        />
      </div>
    </div>
  );
}
