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

import { useMutation, useQueryClient } from "@tanstack/react-query";
import { useNavigate } from "@tanstack/react-router";
import { PlusIcon } from "lucide-react";
import { ErrorAlert } from "@/components/feedback/error-alert";
import { resourceListKey } from "@/components/resource/api";
import { ResourceListPage } from "@/components/resource/resource-list-page";
import { useWorkingProject } from "@/components/resource/working-project";
import { Button } from "@/components/ui/button";
import { createSession, sessionDeletion } from "../api";

/** The name a session has until someone gives it one. */
const newSessionName = "Untitled session";

/**
 * The sessions the user may open, in the project they work in: their own, those shared with them, and those in a
 * project shared with them, with the button that starts one there.
 */
export function SessionListPage() {
  const navigate = useNavigate();
  const queryClient = useQueryClient();
  const working = useWorkingProject();
  const create = useMutation({
    mutationFn: () => createSession(newSessionName, { project: working?.id }),
    // A new session opens at once.
    onSuccess: async session => {
      await queryClient.invalidateQueries({ queryKey: resourceListKey("session") });
      await navigate({ to: "/sessions/$sessionId", params: { sessionId: session.id } });
    },
  });

  return (
    <ResourceListPage
      kind="session"
      project={working}
      actions={
        <Button
          disabled={create.isPending}
          onClick={() => create.mutate()}>
          <PlusIcon />
          New session
        </Button>
      }
      notice={<ErrorAlert error={create.error} />}
      deletion={sessionDeletion}
      emptyDescription="A session is a graph of the data you work on and what is made of it, which you share with the people you work with."
    />
  );
}
