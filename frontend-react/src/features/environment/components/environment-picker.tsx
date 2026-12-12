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

import { useInfiniteQuery } from "@tanstack/react-query";
import { type Environment, resourceListQuery } from "@/components/resource/api";
import {
  Select,
  SelectContent,
  SelectGroup,
  SelectItem,
  SelectLabel,
  SelectTrigger,
  SelectValue,
} from "@/components/ui/select";
import { isOwn } from "@/lib/resource";
import { builtinName, isBasedOn } from "../api";

export interface EnvironmentPickerProps {
  /** The id that the field's label points to. */
  id: string;
  /** The id of the environment picked; undefined while none is, and the operator runs in the one it needs. */
  value: number | undefined;
  /** The key of the environment that comes with Texera the operator needs, such as "plotting", if it needs one. */
  required?: string;
  disabled?: boolean;
  onChange: (value: number | undefined) => void;
}

// The choice of none: a choice is text, and an environment is picked by its id.
const none = "none";

/**
 * Picks the environment an operator runs its Python in, among those the user may use: their own, those shared with
 * them and those that come with Texera, each based on the one the operator needs, where it needs one. Picking none
 * runs it in the newest version of the one it needs, or of Default, which therefore is not offered again. One picked
 * earlier that is no longer among them stays, so that it is seen and changed: compiling the workflow says why it
 * cannot run in it.
 */
export function EnvironmentPicker({ id, value, required, disabled, onChange }: EnvironmentPickerProps) {
  const { data, error } = useInfiniteQuery(resourceListQuery({ kind: "environment" }));
  const all = data?.pages.flatMap(page => page.resources) ?? [];
  const fallback = required ?? "default";
  const offered = all.filter(
    environment => environment.builtinKey !== fallback && (!required || isBasedOn(environment, required, all))
  );
  const builtins = offered.filter(environment => environment.builtinKey !== undefined);
  const others = offered.filter(environment => environment.builtinKey === undefined);
  const apart = value !== undefined && !offered.some(environment => environment.id === value);

  return (
    <div className="space-y-1">
      <Select
        value={value === undefined ? none : String(value)}
        disabled={disabled}
        onValueChange={chosen => onChange(chosen === none ? undefined : Number(chosen))}>
        <SelectTrigger
          id={id}
          className="w-full">
          <SelectValue />
        </SelectTrigger>
        <SelectContent position="popper">
          <SelectItem value={none}>
            {required ? `${builtinName(required)}, which it needs` : builtinName(fallback)}
          </SelectItem>
          {apart && (
            <SelectItem value={String(value)}>{pickedLabel(value, all, required, data !== undefined)}</SelectItem>
          )}
          {others.length > 0 && (
            <SelectGroup>
              <SelectLabel>Yours and shared with you</SelectLabel>
              {others.map(environment => (
                <SelectItem
                  key={environment.id}
                  value={String(environment.id)}>
                  {isOwn(environment)
                    ? environment.name
                    : `${environment.name}, ${environment.ownerName ?? environment.owner}'s`}
                </SelectItem>
              ))}
            </SelectGroup>
          )}
          {builtins.length > 0 && (
            <SelectGroup>
              <SelectLabel>Come with Texera</SelectLabel>
              {builtins.map(environment => (
                <SelectItem
                  key={environment.id}
                  value={String(environment.id)}>
                  {environment.name}
                </SelectItem>
              ))}
            </SelectGroup>
          )}
        </SelectContent>
      </Select>
      {error && (
        <p
          role="alert"
          className="text-sm text-destructive">
          Your environments could not be listed, so only the one it runs in without a pick is offered.
        </p>
      )}
    </div>
  );
}

/**
 * What the environment picked is shown as where it is not offered: why, once the environments are listed. The one that
 * none stands for is offered as none, but may have been picked itself.
 */
function pickedLabel(id: number, all: readonly Environment[], required: string | undefined, listed: boolean): string {
  if (!listed) return `Environment ${id}`;
  const picked = all.find(environment => environment.id === id);
  if (!picked) return `Environment ${id}, which you cannot use`;
  if (required && !isBasedOn(picked, required, all)) {
    return `${picked.name}, which is not based on ${builtinName(required)}`;
  }
  return picked.name;
}
