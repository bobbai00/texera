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
import { BoxIcon, CheckIcon, DatabaseIcon, PlusIcon, XIcon } from "lucide-react";
import { Button } from "@/components/ui/button";
import type { ResourceReference } from "../protocol";

const kinds = {
  dataset: { name: "Dataset", icon: DatabaseIcon },
  model: { name: "Model", icon: BoxIcon },
} as const;

export interface ResourceCardProps {
  resource: ResourceReference;
  /** Whether it is picked to go with the next message. */
  picked?: boolean;
  /** Picks it, or lets go of it. Without it the card only shows the resource, as in a message that was sent. */
  onPick?: (picked: boolean) => void;
}

/**
 * A dataset or a model the agent found, or a person picked: what it is, in its owner's words, and the version a
 * workflow would read. Its button picks it to go with the next message, so that "this model" is this one.
 */
export function ResourceCard({ resource, picked = false, onPick }: ResourceCardProps) {
  const { name, icon: Icon } = kinds[resource.kind];
  const made = [resource.framework, resource.format].filter(Boolean).join(", ");
  return (
    <article
      aria-label={`${name} ${resource.name}`}
      className={cn(
        "flex gap-2 rounded-lg border bg-card p-2.5 text-sm transition-colors",
        picked && "border-primary bg-primary/5"
      )}>
      <Icon
        aria-hidden
        className="mt-0.5 size-4 shrink-0 text-muted-foreground"
      />
      <div className="min-w-0 flex-1">
        <p className="flex items-baseline gap-2">
          <span className="truncate font-medium">{resource.name}</span>
          <span className="shrink-0 text-xs text-muted-foreground">
            {name}
            {made && ` · ${made}`}
          </span>
        </p>
        {resource.description && <p className="mt-0.5 line-clamp-2 text-muted-foreground">{resource.description}</p>}
        {resource.version && (
          <p
            className="mt-1 truncate text-xs text-muted-foreground"
            title={resource.version}>
            {resource.version}
          </p>
        )}
      </div>
      {onPick && (
        <Button
          variant={picked ? "default" : "outline"}
          size="icon-sm"
          aria-pressed={picked}
          aria-label={picked ? `Take ${resource.name} out of your message` : `Add ${resource.name} to your message`}
          title={picked ? "Take it out of your message" : "Add it to your message"}
          className="shrink-0"
          onClick={() => onPick(!picked)}>
          {picked ? <CheckIcon /> : <PlusIcon />}
        </Button>
      )}
    </article>
  );
}

/** A picked dataset or model, as a chip: in the box where a message is written, or on a message that was sent. */
export function ResourceChip({ resource, onRemove }: { resource: ResourceReference; onRemove?: () => void }) {
  const { name, icon: Icon } = kinds[resource.kind];
  return (
    <span
      title={resource.path ?? resource.name}
      className="inline-flex max-w-full items-center gap-1 rounded-md border bg-background py-0.5 pr-1 pl-1.5 text-xs">
      <Icon
        aria-hidden
        className="size-3 shrink-0 text-muted-foreground"
      />
      <span className="sr-only">{name}</span>
      <span className="truncate">{resource.name}</span>
      {onRemove && (
        <button
          type="button"
          aria-label={`Take ${resource.name} out of your message`}
          className="rounded-sm text-muted-foreground hover:text-foreground"
          onClick={onRemove}>
          <XIcon
            aria-hidden
            className="size-3"
          />
        </button>
      )}
    </span>
  );
}
