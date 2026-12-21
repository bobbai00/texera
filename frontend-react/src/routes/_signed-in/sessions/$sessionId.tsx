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

import { useSuspenseQuery } from "@tanstack/react-query";
import { createFileRoute } from "@tanstack/react-router";
import { useMainNavigation } from "@/app/use-main-navigation";
import { useSignedInUser } from "@/app/use-signed-in-user";
import { FullPageShell } from "@/components/layout/shell";
import { publicSettingsQuery } from "@/components/settings/api";
import { ResourceGraphCanvas } from "@/features/resource-graph/components/resource-graph-canvas";
import { ResourceGraphList } from "@/features/resource-graph/components/resource-graph-list";
import { sessionQuery } from "@/features/session/api";
import { SessionPage } from "@/features/session/components/session-page";
import { operatorMetadataQuery } from "@/features/workflow/api";
import { useWorkflowEditing } from "@/features/workflow/use-workflow-editing";
import type { SignedInUser } from "@/lib/sign-in";
import type { OperatorMetadata } from "@/lib/workflow/operator-schema";

// A session's page, for whoever it is shared with: its graph, which everyone in its room sees change together. Its
// draft is a workflow document (design/session.md), so the room is the one a workflow's editor enters.
export const Route = createFileRoute("/_signed-in/sessions/$sessionId")({
  params: {
    // A session's id is a number; any other address is not found.
    parse: ({ sessionId }) => (/^\d+$/.test(sessionId) ? { sessionId: Number(sessionId) } : false),
    stringify: ({ sessionId }) => ({ sessionId: String(sessionId) }),
  },
  loader: async ({ context: { queryClient }, params: { sessionId } }) => {
    await Promise.all([
      queryClient.ensureQueryData(sessionQuery(sessionId)),
      queryClient.ensureQueryData(operatorMetadataQuery()),
      // What the navigation beside the page shows.
      queryClient.ensureQueryData(publicSettingsQuery()),
    ]);
  },
  // Another session is another room: nothing of one may show in the next.
  remountDeps: ({ params }) => params,
  component: SessionRoute,
});

function SessionRoute() {
  const signedIn = useSignedInUser();
  const { data: metadata } = useSuspenseQuery(operatorMetadataQuery());
  // The sign-in has just ended, and the guard is on its way to the sign-in page.
  if (!signedIn) return null;
  return (
    <Session
      signedIn={signedIn}
      metadata={metadata}
    />
  );
}

/** The page of two features: the session, and its graph, which the room it shares with a workflow's editor fills. */
function Session({ signedIn, metadata }: { signedIn: SignedInUser; metadata: OperatorMetadata }) {
  const { sessionId } = Route.useParams();
  const navigate = Route.useNavigate();
  const navigation = useMainNavigation();
  const { data: session } = useSuspenseQuery(sessionQuery(sessionId));
  const editing = useWorkflowEditing(sessionId, metadata, signedIn.name);
  const { content, schemas, outputSchemas, collaborators, me, save, offline, saveProblem } = editing;
  return (
    <FullPageShell
      user={signedIn}
      {...navigation}>
      <SessionPage
        session={session}
        me={me}
        others={collaborators}
        saving={{ save, offline, ...(saveProblem && { problem: saveProblem }) }}
        contents={
          <ResourceGraphList
            content={content}
            schemas={schemas}
            outputSchemas={outputSchemas}
          />
        }
        graph={
          <ResourceGraphCanvas
            content={content}
            schemas={schemas}
            outputSchemas={outputSchemas}
            collaborators={collaborators}
            empty="Nothing is on this session yet."
          />
        }
        onDeleted={() => navigate({ to: "/sessions" })}
      />
    </FullPageShell>
  );
}
