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
import { ChevronDownIcon, HandIcon, type LucideIcon, ZapIcon } from "lucide-react";
import { Button } from "@/components/ui/button";
import {
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuLabel,
  DropdownMenuRadioGroup,
  DropdownMenuRadioItem,
  DropdownMenuTrigger,
} from "@/components/ui/dropdown-menu";
import type { AgentMode } from "../protocol";

/** What each mode is called, what it means for the person, and its mark. */
const modes: Record<AgentMode, { label: string; means: string; icon: LucideIcon }> = {
  manual: {
    label: "Manual",
    means: "The agent asks before it makes or shares anything, and what it executes waits for approval.",
    icon: HandIcon,
  },
  auto: { label: "Auto", means: "The agent goes ahead without asking.", icon: ZapIcon },
};

const isMode = (value: string): value is AgentMode => value in modes;

export interface ModeChoiceProps {
  /** Whether the agent waits for the person before it makes, shares or executes something, and what changes that. */
  mode: AgentMode;
  onMode: (mode: AgentMode) => void;
  /** Whether it stands where there is room, as in a chat on a page of its own: it is then a size larger. */
  roomy?: boolean;
}

/**
 * The mode the agent works in, in the box a message is written in: a quiet button that says the mode, and opens to
 * both with what each means. Auto, which lets the agent go ahead by itself, is marked in the app's colour.
 */
export function ModeChoice({ mode, onMode, roomy = false }: ModeChoiceProps) {
  const { label, means, icon: Icon } = modes[mode];
  return (
    <DropdownMenu>
      <DropdownMenuTrigger asChild>
        <Button
          type="button"
          variant="ghost"
          size={roomy ? "default" : "sm"}
          aria-label={`Mode: ${label}`}
          title={means}
          className={cn(
            "rounded-full",
            mode === "auto"
              ? "bg-primary/10 text-primary hover:bg-primary/15 hover:text-primary"
              : "text-muted-foreground"
          )}>
          <Icon data-icon="inline-start" />
          {label}
          <ChevronDownIcon
            data-icon="inline-end"
            className="opacity-60"
          />
        </Button>
      </DropdownMenuTrigger>
      <DropdownMenuContent
        side="top"
        align="start"
        className="w-72">
        <DropdownMenuLabel>How the agent works</DropdownMenuLabel>
        <DropdownMenuRadioGroup
          value={mode}
          onValueChange={value => isMode(value) && onMode(value)}>
          {Object.entries(modes).map(([value, { label, means, icon: Icon }]) => (
            <DropdownMenuRadioItem
              key={value}
              value={value}
              className="py-2">
              <span className="flex items-start gap-2.5">
                <Icon className="mt-0.5 text-muted-foreground" />
                <span className="flex flex-col gap-0.5">
                  <span className="font-medium">{label}</span>
                  <span className="text-muted-foreground">{means}</span>
                </span>
              </span>
            </DropdownMenuRadioItem>
          ))}
        </DropdownMenuRadioGroup>
      </DropdownMenuContent>
    </DropdownMenu>
  );
}
