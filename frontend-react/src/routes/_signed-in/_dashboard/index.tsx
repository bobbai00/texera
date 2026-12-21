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
import { useSignedInUser } from "@/app/use-signed-in-user";
import { useWorkingProject } from "@/components/resource/working-project";
import { StartChat } from "@/features/agent/components/start-chat";

// Where the app opens: a chat with the agent. A chat that was started is named in the address by its id, ?chat=57, so
// that it is there again after a reload, and from the list of chats in the navigation. The chat has the window's
// height and scrolls inside itself, so its box stays in view however long the chat grows.
export const Route = createFileRoute("/_signed-in/_dashboard/")({
  staticData: { fullPage: true },
  validateSearch: (search: Record<string, unknown>): { chat?: number } => {
    const chat = Number(search.chat);
    // Anything else an address says of a chat names none: said outright, since what is left unsaid stays as it came.
    return { chat: Number.isInteger(chat) && chat > 0 ? chat : undefined };
  },
  component: StartPage,
});

function StartPage() {
  const { chat } = Route.useSearch();
  const navigate = Route.useNavigate();
  const signedIn = useSignedInUser();
  const working = useWorkingProject();
  const started = useCallback((chatId: number) => void navigate({ search: { chat: chatId } }), [navigate]);
  // Once the agent starts the workflow the chat builds, the page becomes that workflow's editor, and the chat moves
  // into its Agent panel: the browser moves it from here to there.
  const moved = useCallback(
    (chatId: number, workflowId: number) =>
      void navigate({
        to: "/workflows/$workflowId",
        params: { workflowId },
        search: { chat: chatId },
        replace: true,
        viewTransition: true,
      }),
    [navigate]
  );
  if (!signedIn) return null;
  return (
    <StartChat
      chatId={chat}
      userId={signedIn.userId}
      userName={signedIn.name}
      onStarted={started}
      onWorkflow={moved}
      attach={file => attachToChat(file, working?.id)}
    />
  );
}
