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

import { FileCodeIcon } from "lucide-react";
import { lazy, Suspense } from "react";
import type { Awareness } from "y-protocols/awareness";
import type { Text } from "yjs";
import { CollaboratorAvatar } from "@/components/canvas/collaborator-avatar";
import { FloatingPanel } from "@/components/floating/floating-panel";
import type { FloatingPanelState } from "@/components/floating/use-floating-panel";
import { PagePending } from "@/components/layout/page";
import { type CodeLanguage, codeLanguageNames } from "@/lib/workflow/code";
import type { OperationNode } from "@/lib/workflow/model";
import type { Collaborator } from "@/lib/workflow/presence";

// The code editor is loaded when someone first opens an operation's code: most workflows are edited without it.
const CodePanel = lazy(() => import("./code-panel").then(module => ({ default: module.CodePanel })));

export interface CodeWindowProps {
  panel: FloatingPanelState;
  operation: OperationNode;
  /** The name the operation goes by. */
  name: string;
  /** The operation's code, as text shared with whoever else has it open. */
  text: Text;
  language: CodeLanguage;
  /** The others in the workflow's room: those who have this code open too are shown at its head. */
  collaborators: Collaborator[];
  /** Where each person's cursor is in the code they have open. */
  awareness?: Awareness;
  readOnly: boolean;
  onClose: () => void;
}

/** An operation's code in the panel on the right, with whoever else has it open, to read or to write together. */
export function CodeWindow({
  panel,
  operation,
  name,
  text,
  language,
  collaborators,
  awareness,
  readOnly,
  onClose,
}: CodeWindowProps) {
  const alsoHere = collaborators.filter(each => each.code === operation.id);
  return (
    <FloatingPanel
      panel={panel}
      title={name}
      label={`Code of ${name}`}
      icon={FileCodeIcon}
      status={`${codeLanguageNames[language]}${readOnly ? ", view only" : ""}`}
      actions={
        alsoHere.length > 0 && (
          <ul
            aria-label="Also in this code"
            className="mr-1 flex -space-x-1">
            {alsoHere.map(collaborator => (
              <li
                key={collaborator.clientId}
                className="rounded-full ring-2 ring-background">
                <CollaboratorAvatar collaborator={collaborator} />
              </li>
            ))}
          </ul>
        )
      }
      onClose={onClose}
      closeLabel="Close the code">
      <Suspense fallback={<PagePending />}>
        <CodePanel
          // Another operation's code is another editor.
          key={operation.id}
          operation={operation}
          name={name}
          text={text}
          language={language}
          awareness={awareness}
          readOnly={readOnly}
        />
      </Suspense>
    </FloatingPanel>
  );
}
