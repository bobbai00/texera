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
import type { ReactNode } from "react";
import { Button } from "@/components/ui/button";

/** One of the answers an approval takes. */
export interface ApprovalOption {
  label: string;
  /** What it says more of itself, as a computing unit to execute on does. */
  description?: string;
  /** Why it cannot be taken now, while it cannot. */
  problem?: string;
}

export interface ApprovalCardProps {
  /** What the card is, by the name assistive technology gives it. */
  label: string;
  question: string;
  options: ApprovalOption[];
  /** Takes the person's pick, by its place among the options. Without it, as for someone who only reads, none is. */
  onDecide?: (option: number) => void;
  /** Whether it is read at the size of a page's text, as in a chat on a page of its own. */
  roomy?: boolean;
  className?: string;
  /** What is about to be done. */
  children?: ReactNode;
}

/**
 * What an agent waits on a person for before it goes on: what it is about to do, and the choices. The first choice is
 * what the agent would do itself, and is drawn as the one to take. Choices that say more of themselves stand one under
 * the other; plain ones side by side.
 */
export function ApprovalCard({
  label,
  question,
  options,
  onDecide,
  roomy = false,
  className,
  children,
}: ApprovalCardProps) {
  const described = options.some(option => option.description);
  return (
    <div
      role="group"
      aria-label={label}
      className={cn(
        "rounded-lg border border-primary/40",
        roomy ? "space-y-3 p-4 text-base" : "space-y-2 p-3 text-sm",
        className
      )}>
      <p className="font-medium">{question}</p>
      {children}
      <ul className={described ? "space-y-1.5" : "flex flex-wrap gap-2"}>
        {options.map((option, index) => (
          <li key={option.label}>
            <Button
              variant={index === 0 ? "default" : "outline"}
              size="sm"
              disabled={!onDecide || option.problem !== undefined}
              title={option.problem}
              className={cn(
                described && "h-auto w-full flex-col items-start gap-0 py-1.5 text-left whitespace-normal",
                roomy && "text-sm"
              )}
              onClick={() => onDecide?.(index)}>
              <span>{option.label}</span>
              {option.description && (
                <span className={cn("font-normal opacity-80", roomy ? "text-sm" : "text-xs")}>
                  {option.description}
                </span>
              )}
            </Button>
          </li>
        ))}
      </ul>
    </div>
  );
}
