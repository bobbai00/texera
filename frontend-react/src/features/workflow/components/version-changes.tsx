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

import { cn } from "cn";
import { lazy, type ReactNode, Suspense, useState } from "react";
import { EmptyState } from "@/components/feedback/empty-state";
import { PagePending } from "@/components/layout/page";
import { Button } from "@/components/ui/button";
import { Dialog, DialogContent, DialogDescription, DialogHeader, DialogTitle } from "@/components/ui/dialog";
import { codeLanguage, codeProperty } from "@/lib/workflow/code";
import {
  isUnchanged,
  type OperationChange,
  type PutResource,
  type ValueChange,
  type WorkflowDiff,
} from "@/lib/workflow/diff";
import type { OperationNode, Port, Read, ResultNode } from "@/lib/workflow/model";
import { operatorName } from "@/lib/workflow/operator-name";
import type { OperatorSchema } from "@/lib/workflow/operator-schema";
import { fieldLabel, type PropertyField, resolve } from "@/lib/workflow/property-schema";
import { changeTexts, valueText } from "@/lib/workflow/summary";
import { ResultVersionName, VersionName } from "./operation-reads";

export interface VersionChangesProps {
  diff: WorkflowDiff;
  /** The operator types, whose schemas name the settings. */
  schemas: Map<string, OperatorSchema>;
  /** Brings a node on the canvas into view, and selects it, by its id. */
  onShow: (id: string) => void;
}

// The code editor is loaded when someone first asks to see how code changed.
const CodeDiff = lazy(() => import("./code-editor").then(module => ({ default: module.CodeDiff })));

const fieldNames: Record<string, string> = {
  name: "Name",
  disabled: "Left out of executions",
  inputPorts: "Input ports",
  outputPorts: "Output ports",
};

/** The operation's own values that hold its ports. */
const portSides = new Set(["inputPorts", "outputPorts"]);

const settingNames: Record<string, string> = {
  dataTransferBatchSize: "Batch size",
  executionMode: "Execution mode",
};

/**
 * What changed between the version shown and what it is compared with: the operations, the resources put on the
 * workflow, the results kept, what reads what, the comments and the settings. Where a node stands is no change.
 */
export function VersionChanges({ diff, schemas, onShow }: VersionChangesProps) {
  if (isUnchanged(diff)) return <EmptyState title="Nothing changed" />;
  const { added, removed, changed, put, takenOff, kept, addedReads, removedReads, notes, settings } = diff;
  const operations = [...diff.after.operations, ...diff.before.operations];
  const operationNamed = (id: string) => {
    const operation = operations.find(each => each.id === id);
    return operation ? operatorName(operation, schemas) : "an operation";
  };
  const results = [...diff.after.results, ...diff.before.results];
  const resultNamed = (result: Pick<ResultNode, "operation">) => `the result of ${operationNamed(result.operation)}`;
  const keptIds = new Set([...diff.after.resultVersions, ...diff.before.resultVersions].map(each => each.id));
  /** What a read reads, in words: a result, a version of one, a version, or an external resource. */
  const readNamed = (read: Read): ReactNode => {
    const result = results.find(each => each.id === read.resource);
    if (result) return resultNamed(result);
    const resource = [diff.after, diff.before]
      .flatMap(content => [...content.versions, ...content.externalResources, ...content.resultVersions])
      .find(each => each.id === read.resource);
    return resource ? (
      <ResourceName
        resource={resource}
        kept={keptIds.has(resource.id)}
        file={read.file}
      />
    ) : (
      "something that is gone"
    );
  };

  return (
    <div className="space-y-5">
      <Group
        title="Added"
        mark="added"
        items={added.map(operation => (
          <OperationItem
            key={operation.id}
            operation={operation}
            name={operatorName(operation, schemas)}
            onShow={onShow}
          />
        ))}
      />
      <Group
        title="Removed"
        mark="removed"
        items={removed.map(operation => (
          <OperationItem
            key={operation.id}
            operation={operation}
            name={operatorName(operation, schemas)}
            onShow={onShow}
          />
        ))}
      />
      <Group
        title="Changed"
        mark="changed"
        items={changed.map(change => (
          <ChangedOperation
            key={change.operation.id}
            change={change}
            name={operatorName(change.operation, schemas)}
            schema={schemas.get(change.operation.operatorType)}
            onShow={onShow}
          />
        ))}
      />
      <Group
        title="Resources"
        items={[
          ...put.map(resource => (
            <li key={`+${resource.id}`}>
              Put on:{" "}
              <ShowButton
                id={resource.id}
                onShow={onShow}>
                <ResourceName
                  resource={resource}
                  kept={keptIds.has(resource.id)}
                />
              </ShowButton>
            </li>
          )),
          ...takenOff.map(resource => (
            <li key={`-${resource.id}`}>
              Taken off:{" "}
              <ResourceName
                resource={resource}
                kept={keptIds.has(resource.id)}
              />
            </li>
          )),
        ]}
      />
      <Group
        title="Results"
        items={kept.map(result => (
          <li key={result.id}>
            {result.kept ? "Kept" : "No longer kept"}:{" "}
            <ShowButton
              id={result.id}
              onShow={onShow}>
              {resultNamed(result)}
            </ShowButton>
          </li>
        ))}
      />
      <Group
        title="Reads"
        items={[
          ...addedReads.map(read => (
            <li key={`+${read.id}`}>
              {operationNamed(read.operation)} reads {readNamed(read)}
            </li>
          )),
          ...removedReads.map(read => (
            <li key={`-${read.id}`}>
              {operationNamed(read.operation)} no longer reads {readNamed(read)}
            </li>
          )),
        ]}
      />
      <Group
        title="Comments"
        items={[
          ...notes.added.map(note => <li key={`+${note.id}`}>Added: “{note.comments.at(0)?.content}”</li>),
          ...notes.changed.map(note => <li key={`~${note.id}`}>Replied to: “{note.comments.at(0)?.content}”</li>),
          ...notes.removed.map(note => <li key={`-${note.id}`}>Removed: “{note.comments.at(0)?.content}”</li>),
        ]}
      />
      <Group
        title="Settings"
        items={settings.map(change => (
          <ValueItem
            key={change.key}
            label={settingNames[change.key] ?? change.key}
            texts={changeTexts(change.before, change.after)}
          />
        ))}
      />
    </div>
  );
}

/**
 * A resource put on a workflow, by its name: a version, or a version of a result a workflow keeps (`kept`), by the
 * catalog's, and an external resource at its commit.
 */
function ResourceName({ resource, kept, file }: { resource: PutResource; kept: boolean; file?: string }) {
  if (kept && "vno" in resource) {
    return (
      <ResultVersionName
        version={resource}
        reader="user"
      />
    );
  }
  return "vno" in resource ? (
    <VersionName
      version={resource}
      file={file}
      reader="user"
    />
  ) : (
    <>{`${resource.name} · ${resource.revision.slice(0, 7)}`}</>
  );
}

const markDots = { added: "bg-success", removed: "bg-destructive", changed: "bg-warning" };

function Group({ title, mark, items }: { title: string; mark?: keyof typeof markDots; items: ReactNode[] }) {
  if (items.length === 0) return null;
  return (
    <section
      aria-label={title}
      className="space-y-2">
      <h3 className="flex items-center gap-2 text-xs font-medium tracking-wide text-muted-foreground uppercase">
        {mark && <span className={cn("size-2 rounded-full", markDots[mark])} />}
        {title}
      </h3>
      <ul className="space-y-2 text-sm">{items}</ul>
    </section>
  );
}

function ShowButton({ id, onShow, children }: { id: string; onShow: (id: string) => void; children: ReactNode }) {
  return (
    <button
      type="button"
      className="font-medium underline-offset-4 hover:underline focus-visible:underline focus-visible:outline-none"
      onClick={() => onShow(id)}>
      {children}
    </button>
  );
}

function OperationItem({
  operation,
  name,
  onShow,
}: {
  operation: OperationNode;
  name: string;
  onShow: (id: string) => void;
}) {
  return (
    <li>
      <ShowButton
        id={operation.id}
        onShow={onShow}>
        {name}
      </ShowButton>
    </li>
  );
}

function ChangedOperation({
  change,
  name,
  schema,
  onShow,
}: {
  change: OperationChange;
  /** The name the operation goes by. */
  name: string;
  schema: OperatorSchema | undefined;
  onShow: (id: string) => void;
}) {
  const { operation, settings, fields } = change;
  const language = codeLanguage(operation.operatorType);
  const root = schema?.jsonSchema ?? {};
  // A setting is read and named as its field of the form, which the operator's schema describes.
  const fieldOf = (key: string): PropertyField => ({
    key,
    schema: resolve(root.properties?.[key] ?? {}, root),
    required: false,
  });
  return (
    <li className="space-y-1">
      <ShowButton
        id={operation.id}
        onShow={onShow}>
        {name}
      </ShowButton>
      <ul className="space-y-1 border-l pl-3 text-muted-foreground">
        {fields.map(field => (
          <ValueItem
            key={field.key}
            label={fieldNames[field.key] ?? field.key}
            texts={portSides.has(field.key) ? portTexts(field) : changeTexts(field.before, field.after)}
          />
        ))}
        {settings.map(setting => {
          if (setting.key === codeProperty && language) {
            return (
              <CodeItem
                key={setting.key}
                name={name}
                change={setting}
                language={language}
              />
            );
          }
          const field = fieldOf(setting.key);
          return (
            <ValueItem
              key={setting.key}
              label={fieldLabel(field)}
              texts={changeTexts(setting.before, setting.after, field, root)}
            />
          );
        })}
      </ul>
    </li>
  );
}

/** A change of an operation's ports, which read by their names, or, where those stayed the same, as any change does. */
function portTexts({ before, after }: ValueChange): [string, string] {
  const names = (ports: unknown) =>
    Array.isArray(ports)
      ? ports.map(port => {
          const { displayName, portID } = (port ?? {}) as Partial<Port>;
          return displayName || portID;
        })
      : ports;
  const named: [string, string] = [valueText(names(before)), valueText(names(after))];
  return named[0] !== named[1] ? named : changeTexts(before, after);
}

/** A value that changed: what it was, and what it is. */
function ValueItem({ label, texts: [before, after] }: { label: string; texts: [string, string] }) {
  return (
    <li>
      <span className="text-foreground">{label}</span>: <del className="decoration-destructive/60">{before}</del> →{" "}
      <ins className="text-foreground no-underline">{after}</ins>
    </li>
  );
}

function CodeItem({
  name,
  change,
  language,
}: {
  name: string;
  change: ValueChange;
  language: NonNullable<ReturnType<typeof codeLanguage>>;
}) {
  const [open, setOpen] = useState(false);
  // Code is text: a value that is not, as from a hand-made workflow, is shown as no code.
  const text = (value: unknown) => (typeof value === "string" ? value : "");
  const [before, after] = [text(change.before), text(change.after)];
  const { added, removed } = lineCounts(before, after);
  return (
    <li className="flex items-center gap-2">
      <span className="text-foreground">Code</span>
      <span>
        <span className="text-success">+{added}</span> <span className="text-destructive">−{removed}</span> lines
      </span>
      <Button
        variant="link"
        size="xs"
        className="h-auto p-0"
        onClick={() => setOpen(true)}>
        Show the changes
      </Button>
      <Dialog
        open={open}
        onOpenChange={setOpen}>
        <DialogContent className="flex h-[80vh] max-w-6xl flex-col sm:max-w-6xl">
          <DialogHeader>
            <DialogTitle>How the code of {name} changed</DialogTitle>
            <DialogDescription>Before on the left, after on the right. Unchanged lines are folded.</DialogDescription>
          </DialogHeader>
          <div className="min-h-0 flex-1 overflow-hidden rounded-md border">
            <Suspense fallback={<PagePending />}>
              <CodeDiff
                label={`Code of ${name}`}
                before={before}
                after={after}
                language={language}
              />
            </Suspense>
          </div>
        </DialogContent>
      </Dialog>
    </li>
  );
}

/** How many lines one text has that the other does not, line by line as a set. */
function lineCounts(before: string, after: string): { added: number; removed: number } {
  const [old, now] = [before.split("\n"), after.split("\n")];
  const count = (lines: string[], other: string[]) => {
    const left = new Map<string, number>();
    for (const line of other) left.set(line, (left.get(line) ?? 0) + 1);
    let missing = 0;
    for (const line of lines) {
      const times = left.get(line) ?? 0;
      if (times > 0) left.set(line, times - 1);
      else missing += 1;
    }
    return missing;
  };
  return { added: count(now, old), removed: count(old, now) };
}
