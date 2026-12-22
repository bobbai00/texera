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

import { type ReactNode, useCallback } from "react";
import type { PortSchemas } from "@/lib/workflow/compilation";
import type { WorkflowDocument } from "@/lib/workflow/document";
import type { OperationNode, WorkflowContent } from "@/lib/workflow/model";
import type { OperatorSchema } from "@/lib/workflow/operator-schema";
import { parameterDeclaration, type ParameterType } from "@/lib/workflow/udf-parameters";
import { OperationReads } from "./components/operation-reads";
import { OperatorProperties } from "./components/operator-properties";
import type { PropertyControls } from "./components/property-form";

export interface OperationSettingsOptions {
  document: WorkflowDocument;
  schemas: Map<string, OperatorSchema>;
  /** What the canvas shows: the workflow, or what is looked at in its place, as a version. */
  content: WorkflowContent;
  /** The columns that arrive at each input of each operation, by its id: none known of what is only looked at. */
  inputSchemas: PortSchemas;
  /** Why each operation cannot be executed as it is, by its id: none said of what is only looked at. */
  problems: Readonly<Record<string, string>>;
  /** The controls of the settings that come from another feature, such as picking an environment. */
  controls?: PropertyControls;
  /** Whether the card changes nothing: on a canvas only looked at, or opened only to read. */
  toRead: boolean;
  /** Whether an operation's code opens only to read, as on a canvas only looked at. */
  codeReadOnly: boolean;
  /** Whether the first setting takes the keyboard as the card opens, as for an operation just added. */
  focusFirst: boolean;
  /** Opens an operation's code, by its id: without it, the code is not offered, as in a version, read in its changes. */
  onOpenCode?: (operationId: string) => void;
  /** The operation whose parameters are kept in step with its code, by its id, and why they cannot be read. */
  stepped?: string;
  parametersProblem?: string;
}

/**
 * What an operation's card holds, as the canvas asks for it: what it reads and its settings, to change, or to read in a
 * version, for a reader, or while someone else edits them, when its code still opens to type in. It is the same from
 * one drawing of the editor to the next while what it shows stays, so the canvas does not draw its nodes again each
 * time someone's pointer moves.
 */
export function useOperationSettings({
  document,
  schemas,
  content,
  inputSchemas,
  problems,
  controls,
  toRead,
  codeReadOnly,
  focusFirst,
  onOpenCode,
  stepped,
  parametersProblem,
}: OperationSettingsOptions): (operation: OperationNode) => ReactNode {
  return useCallback(
    (operation: OperationNode) => {
      const schema = schemas.get(operation.operatorType);
      return (
        schema && (
          <OperatorProperties
            operation={operation}
            schema={schema}
            inputSchemas={inputSchemas[operation.id] ?? []}
            problem={problems[operation.id]}
            reads={
              <OperationReads
                content={content}
                operation={operation}
                schemas={schemas}
                reader="user"
                // What a card open only to read reads stays as it is.
                onRemove={toRead ? undefined : readId => document.remove([readId])}
              />
            }
            controls={controls}
            disabled={toRead}
            codeReadOnly={codeReadOnly}
            focusFirst={focusFirst}
            onProperty={(key, value) => document.setSetting(operation.id, key, value)}
            onRename={name => document.patchOperation(operation.id, { name })}
            onOpenCode={onOpenCode && (() => onOpenCode(operation.id))}
            {...(operation.id === stepped && { parametersProblem })}
            {...(!toRead && {
              onAddParameter: (name: string, type: ParameterType) =>
                declareParameter(document, operation.id, name, type),
            })}
          />
        )
      );
    },
    [
      document,
      schemas,
      content,
      inputSchemas,
      problems,
      controls,
      toRead,
      codeReadOnly,
      focusFirst,
      onOpenCode,
      stepped,
      parametersProblem,
    ]
  );
}

/** Declares one more parameter in an operation's code, and says why it could not, if it could not. */
function declareParameter(
  document: WorkflowDocument,
  operationId: string,
  name: string,
  type: ParameterType
): string | undefined {
  const text = document.code(operationId);
  if (!text) return "The code cannot be changed here.";
  const declaration = parameterDeclaration(text.toJSON(), name, type);
  if ("problem" in declaration) return declaration.problem;
  document.typeCode(operationId, declaration.offset, declaration.text);
  return undefined;
}
