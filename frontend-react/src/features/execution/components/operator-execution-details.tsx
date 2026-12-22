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

import type { ReactNode } from "react";
import type { OperatorExecution } from "@/components/resource/catalog";
import { approvedWords, askedWords, madeWords, messageText, outputWords, readWords } from "../operator-executions";

export interface OperatorExecutionDetailsProps {
  record: OperatorExecution;
  /** The name of each operator on the canvas, by its id, to name what the operation read. */
  operatorNames: Record<string, string>;
}

function Part({ title, children }: { title: string; children: ReactNode }) {
  return (
    <section className="space-y-1">
      <h4 className="text-xs font-medium text-muted-foreground">{title}</h4>
      {children}
    </section>
  );
}

/** A setting's value as it ran: text as it is, anything else as JSON. */
const valueText = (value: unknown) => (typeof value === "string" ? value : JSON.stringify(value));

/**
 * All an execution recorded of an operation: who asked for it, in which chat message, and who approved it; the version
 * of the workflow, the unit and the environment it ran in, and what it failed with; what it read, with where those rows
 * came from; what each of its outputs gave; and its settings as it ran, its code among them.
 */
export function OperatorExecutionDetails({ record, operatorNames }: OperatorExecutionDetailsProps) {
  const approved = approvedWords(record);
  const { askedIn, environment, computingUnit } = record;
  const said = askedIn && messageText(askedIn);
  const ran = [
    `Version ${record.vno} of the workflow`,
    computingUnit && `on ${computingUnit.name}`,
    environment &&
      `in ${environment.name} v${environment.vno}${environment.python ? ` (Python ${environment.python})` : ""}`,
  ].filter(Boolean);
  const settings = Object.entries(record.settings);
  return (
    <div className="space-y-3 text-sm">
      <Part title="Asked">
        <p>{askedWords(record)}</p>
        {askedIn && (
          <blockquote className="border-l-2 pl-2 text-muted-foreground">
            {said ?? `Message ${askedIn.seq} of a chat you may not read`}
          </blockquote>
        )}
        {approved && <p>{approved}</p>}
      </Part>
      <Part title="Ran">
        <p>{ran.join(" ")}</p>
        {record.error && <p className="break-words text-destructive">{record.error}</p>}
      </Part>
      {record.reads.length > 0 && (
        <Part title="Read">
          <ul className="space-y-0.5">
            {record.reads.map(read => {
              const made = madeWords(read, record.eid);
              return (
                <li key={`${read.port}/${read.node}`}>
                  {readWords(read, operatorNames)}
                  {made && <span className="text-muted-foreground"> · {made}</span>}
                </li>
              );
            })}
          </ul>
        </Part>
      )}
      {record.outputs.length > 0 && (
        <Part title="Made">
          <ul className="space-y-0.5">
            {record.outputs.map(output => (
              <li key={output.node}>
                {record.outputs.length > 1 && `Output ${output.port + 1}: `}
                {outputWords(output)}
              </li>
            ))}
          </ul>
        </Part>
      )}
      {settings.length > 0 && (
        <Part title="Settings as it ran">
          <dl className="space-y-1">
            {settings.map(([key, value]) => (
              <div key={key}>
                <dt className="text-xs text-muted-foreground">{key}</dt>
                <dd>
                  <pre className="max-h-40 overflow-auto font-mono text-xs break-words whitespace-pre-wrap">
                    {valueText(value)}
                  </pre>
                </dd>
              </div>
            ))}
          </dl>
        </Part>
      )}
    </div>
  );
}
