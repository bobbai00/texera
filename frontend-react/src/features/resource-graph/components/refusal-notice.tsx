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

import { XIcon } from "lucide-react";
import type { Insets } from "@/components/floating/geometry";
import { Button } from "@/components/ui/button";
import type { Refusal } from "@/lib/resource-graph/canvas";

export interface RefusalNoticeProps {
  refused: Refusal;
  /** How much of each side of the canvas the panels docked there cover: the notice stands between them. */
  insets: Insets;
  /** Closes it: without it, it stays. */
  onDismiss?: () => void;
}

/** A change that was refused, said at the top of the canvas, why it was, until it is closed or another one comes. */
export function RefusalNotice({ refused, insets, onDismiss }: RefusalNoticeProps) {
  return (
    <div
      className="pointer-events-none absolute inset-x-0 top-3 flex justify-center"
      style={{ paddingLeft: insets.left, paddingRight: insets.right }}>
      <p
        // Another refusal is said anew, as an alert.
        key={refused.at}
        role="alert"
        className="pointer-events-auto flex max-w-lg items-center gap-2 rounded-lg border border-destructive/40 bg-card py-1.5 pr-1.5 pl-3 text-sm shadow-md">
        <span className="min-w-0 flex-1">{refused.message}</span>
        {onDismiss && (
          <Button
            variant="ghost"
            size="icon-xs"
            aria-label="Close"
            onClick={onDismiss}>
            <XIcon />
          </Button>
        )}
      </p>
    </div>
  );
}
