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

import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from "@/components/ui/select";
import { cn } from "cn";

export interface ModelChoiceProps {
  /** The models the deployment offers, by their ids. */
  models: string[];
  model: string | undefined;
  onChoose: (model: string) => void;
  className?: string;
}

/** Which model a new chat's agent thinks with, where the deployment offers more than one. Nothing otherwise. */
export function ModelChoice({ models, model, onChoose, className }: ModelChoiceProps) {
  if (models.length < 2) return null;
  return (
    <label className={cn("flex items-center gap-2 text-sm text-muted-foreground", className)}>
      Model
      <Select
        value={model}
        onValueChange={onChoose}>
        <SelectTrigger
          size="sm"
          aria-label="Model">
          <SelectValue />
        </SelectTrigger>
        <SelectContent>
          {models.map(each => (
            <SelectItem
              key={each}
              value={each}>
              {each}
            </SelectItem>
          ))}
        </SelectContent>
      </Select>
    </label>
  );
}
