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
import { CheckIcon, CrosshairIcon, PlusIcon, XIcon } from "lucide-react";
import { PageLink } from "@/components/layout/page-link";
import { resourceKinds } from "@/components/resource/kinds";
import { Button } from "@/components/ui/button";
import type { OperatorReference, ResourceReference } from "../protocol";
import type { AddedResource } from "../turns";

export interface ResourceCardProps {
  resource: ResourceReference;
  /** Whether it is picked to go with the next message. */
  picked?: boolean;
  /** Picks it, or lets go of it. Without it the card only shows the resource, as in a message that was sent. */
  onPick?: (picked: boolean) => void;
}

/** How a card of something the agent recommends or added looks, whatever it is. */
const cardLook = "flex gap-2 rounded-lg border bg-card p-2.5 text-sm transition-colors";

/**
 * A dataset or a model the agent recommends: what it is, in its owner's words, and the version a workflow would read,
 * with its name a link to its page. Its button picks it to go with the next message, so that "this model" is this one.
 */
export function ResourceCard({ resource, picked = false, onPick }: ResourceCardProps) {
  const { singular, icon: Icon, page } = resourceKinds[resource.kind];
  const made = [resource.framework, resource.format].filter(Boolean).join(", ");
  return (
    <article
      aria-label={`${singular} ${resource.name}`}
      className={cn(cardLook, picked && "border-primary bg-primary/5")}>
      <Icon
        aria-hidden
        className="mt-0.5 size-4 shrink-0 text-muted-foreground"
      />
      <div className="min-w-0 flex-1">
        <p className="flex items-baseline gap-2">
          <PageLink
            page={page(resource.id)}
            className="truncate font-medium underline-offset-2 hover:underline">
            {resource.name}
          </PageLink>
          <span className="shrink-0 text-xs text-muted-foreground">
            {singular}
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

/**
 * An external resource the agent added, such as a repository on GitHub that someone named to it: what it is, in its
 * provider's words, where it is kept and the commit Texera refers to it at, with its name a link to its page.
 */
export function AddedResourceCard({ resource }: { resource: AddedResource }) {
  const { singular, icon: Icon, page } = resourceKinds["external-resource"];
  return (
    <article
      aria-label={`${singular} ${resource.name}`}
      className={cardLook}>
      <Icon
        aria-hidden
        className="mt-0.5 size-4 shrink-0 text-muted-foreground"
      />
      <div className="min-w-0 flex-1">
        <p className="flex items-baseline gap-2">
          <PageLink
            page={page(resource.id)}
            className="truncate font-medium underline-offset-2 hover:underline">
            {resource.name}
          </PageLink>
          <span className="shrink-0 text-xs text-muted-foreground">{singular}</span>
        </p>
        {resource.description && <p className="mt-0.5 line-clamp-2 text-muted-foreground">{resource.description}</p>}
        <p
          className="mt-1 truncate text-xs text-muted-foreground"
          title={`${resource.url} at ${resource.revision}`}>
          {resource.url.replace(/^https?:\/\//, "")} · {resource.revision.slice(0, 7)}
        </p>
      </div>
    </article>
  );
}

/**
 * A picked dataset or model, as a chip: in the box where a message is written, or on a message that was sent. Its
 * title names the version too, where it has one.
 */
export function ResourceChip({ resource, onRemove }: { resource: ResourceReference; onRemove?: () => void }) {
  const { singular, icon: Icon } = resourceKinds[resource.kind];
  return (
    <span
      title={resource.version ? `${resource.name} · ${resource.version}` : resource.name}
      className={chipLook}>
      <Icon
        aria-hidden
        className="size-3 shrink-0 text-muted-foreground"
      />
      <span className="sr-only">{singular}</span>
      <span className="truncate">{resource.name}</span>
      {onRemove && (
        <RemoveButton
          name={resource.name}
          onRemove={onRemove}
        />
      )}
    </span>
  );
}

/**
 * The operator of the workflow that a message is about, as a chip: in the box where a message is written, or on a
 * message that was sent, where it selects the operator on the canvas, if the page has one.
 */
export function OperatorChip({
  operator,
  onShow,
  onRemove,
}: {
  operator: OperatorReference;
  /** Selects the operator on the canvas. Without it, the chip only says which it is. */
  onShow?: () => void;
  onRemove?: () => void;
}) {
  const about = `About: ${operator.name}`;
  return (
    <span
      title={operator.operatorType}
      className={chipLook}>
      <CrosshairIcon
        aria-hidden
        className="size-3 shrink-0 text-muted-foreground"
      />
      {onShow ? (
        <button
          type="button"
          title="Select it on the canvas"
          className="truncate rounded-sm hover:underline focus-visible:ring-2 focus-visible:ring-ring focus-visible:outline-none"
          onClick={onShow}>
          {about}
        </button>
      ) : (
        <span className="truncate">{about}</span>
      )}
      {onRemove && (
        <RemoveButton
          name={operator.name}
          onRemove={onRemove}
        />
      )}
    </span>
  );
}

/** How a chip of what goes with a message looks. */
const chipLook = "inline-flex max-w-full items-center gap-1 rounded-md border bg-background py-0.5 pr-1 pl-1.5 text-xs";

/** The button of a chip in the box that takes what it names out of the message. */
function RemoveButton({ name, onRemove }: { name: string; onRemove: () => void }) {
  return (
    <button
      type="button"
      aria-label={`Take ${name} out of your message`}
      className="rounded-sm text-muted-foreground hover:text-foreground"
      onClick={onRemove}>
      <XIcon
        aria-hidden
        className="size-3"
      />
    </button>
  );
}
