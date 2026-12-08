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

import { ChevronDownIcon } from "lucide-react";
import { Button } from "@/components/ui/button";
import {
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuLabel,
  DropdownMenuRadioGroup,
  DropdownMenuRadioItem,
  DropdownMenuTrigger,
} from "@/components/ui/dropdown-menu";

export interface ModelChoiceProps {
  /** The models the deployment offers, by their ids. */
  models: string[];
  /** The model the chat's agent thinks with. */
  model: string | undefined;
  /** Chooses the model a new chat is started with. Without it, as for a chat that is there, the model is only said. */
  onChoose?: (model: string) => void;
  /** Whether it stands where there is room, as in a chat on a page of its own: it is then a size larger. */
  roomy?: boolean;
}

/**
 * The model the chat's agent thinks with, in the box a message is written in. For a new chat, where the deployment
 * offers more than one, it is a quiet button that opens to them all. Otherwise it only says the model.
 */
export function ModelChoice({ models, model, onChoose, roomy = false }: ModelChoiceProps) {
  if (model === undefined) return null;
  if (!onChoose || models.length < 2) {
    return (
      <span
        title="The model this chat's agent thinks with"
        className={roomy ? "px-2 text-sm text-muted-foreground" : "px-2 text-xs text-muted-foreground"}>
        {model}
      </span>
    );
  }
  return (
    <DropdownMenu>
      <DropdownMenuTrigger asChild>
        <Button
          type="button"
          variant="ghost"
          size={roomy ? "default" : "sm"}
          aria-label={`Model: ${model}`}
          title="The model the new chat's agent thinks with"
          className="rounded-full text-muted-foreground">
          {model}
          <ChevronDownIcon
            data-icon="inline-end"
            className="opacity-60"
          />
        </Button>
      </DropdownMenuTrigger>
      <DropdownMenuContent
        side="top"
        align="end">
        <DropdownMenuLabel>Model</DropdownMenuLabel>
        <DropdownMenuRadioGroup
          value={model}
          onValueChange={onChoose}>
          {models.map(each => (
            <DropdownMenuRadioItem
              key={each}
              value={each}>
              {each}
            </DropdownMenuRadioItem>
          ))}
        </DropdownMenuRadioGroup>
      </DropdownMenuContent>
    </DropdownMenu>
  );
}
