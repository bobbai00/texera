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

import { createFileRoute } from "@tanstack/react-router";
import { useCallback } from "react";
import { attachToChat } from "@/app/attach-to-chat";
import { useSession } from "@/app/use-session";
import { StartChat } from "@/features/agent/components/start-chat";

// Where the app opens: a chat with the agent. A chat that was started is named in the address, ?chat=chat-3-1f2e, so
// that it is there again after a reload, and from the start page's recent chats.
export const Route = createFileRoute("/_signed-in/_dashboard/")({
  validateSearch: (search: Record<string, unknown>): { chat?: string } =>
    typeof search.chat === "string" && search.chat !== "" ? { chat: search.chat } : {},
  component: StartPage,
});

function StartPage() {
  const { chat } = Route.useSearch();
  const navigate = Route.useNavigate();
  const session = useSession();
  const started = useCallback((chatId: string) => void navigate({ search: { chat: chatId } }), [navigate]);
  // Once the agent starts the workflow the chat builds, the page becomes that workflow's editor, and the chat moves
  // into its Agent panel: the browser moves it from here to there.
  const moved = useCallback(
    (chatId: string, workflowId: number) =>
      void navigate({
        to: "/workflows/$workflowId",
        params: { workflowId },
        search: { chat: chatId },
        replace: true,
        viewTransition: true,
      }),
    [navigate]
  );
  if (!session) return null;
  return (
    <StartChat
      chatId={chat}
      userId={session.userId}
      userName={session.name}
      onStarted={started}
      onWorkflow={moved}
      attach={attachToChat}
    />
  );
}
