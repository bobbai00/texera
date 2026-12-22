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

import { type ReactNode, useMemo, useState } from "react";
import { FloatingArea } from "@/components/floating/floating-area";
import type { GraphOpening } from "@/lib/resource-graph/canvas";
import type { Reader } from "@/lib/sign-in";
import type { OperationNode, WorkflowContent } from "@/lib/workflow/model";
import type { OperatorMetadata } from "@/lib/workflow/operator-schema";
import { OperationReads } from "./operation-reads";
import { OperatorProperties } from "./operator-properties";
import type { ResourcesShown } from "./resources-shown";

export interface WorkflowViewProps {
  content: WorkflowContent;
  metadata: OperatorMetadata;
  /** Who looks at it, among whose datasets and models a version is looked up: the user's, or the public ones. */
  reader: Reader;
  /** The workflow's canvas, from the feature that draws it. */
  graph: (shown: ResourcesShown) => ReactNode;
}

/**
 * A workflow to look at, as a public one is shown to whoever it is not shared with: its canvas, where a version opens
 * what the viewer may read of it, and an operation's card what it reads and its settings. Nothing in it can be changed.
 */
export function WorkflowView({ content, metadata, reader, graph }: WorkflowViewProps) {
  const schemas = useMemo(() => new Map(metadata.operators.map(schema => [schema.operatorType, schema])), [metadata]);
  /** The card that is open. */
  const [opened, setOpened] = useState<GraphOpening>();

  function settings(operation: OperationNode) {
    const schema = schemas.get(operation.operatorType);
    return (
      schema && (
        <OperatorProperties
          operation={operation}
          schema={schema}
          inputSchemas={[]}
          reads={
            <OperationReads
              content={content}
              operation={operation}
              schemas={schemas}
              reader={reader}
            />
          }
          disabled
          onProperty={() => {}}
        />
      )
    );
  }

  return (
    <FloatingArea
      className="min-h-0 flex-1 rounded-lg border"
      panels={null}>
      {graph({ content, schemas, outputSchemas: {}, settings, reader, opened, onOpen: setOpened })}
    </FloatingArea>
  );
}
