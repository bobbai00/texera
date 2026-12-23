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
import { Button } from "@/components/ui/button";

export interface ClosableAlertProps {
  message: string;
  /** Closes it: without it, it stays. */
  onClose?: () => void;
}

/** Why something was refused, said over what it was asked of, as a workflow's canvas, until it is closed. */
export function ClosableAlert({ message, onClose }: ClosableAlertProps) {
  return (
    <p
      role="alert"
      className="flex max-w-lg items-center gap-2 rounded-lg border border-destructive/40 bg-card py-1.5 pr-1.5 pl-3 text-sm shadow-md">
      <span className="min-w-0 flex-1">{message}</span>
      {onClose && (
        <Button
          variant="ghost"
          size="icon-xs"
          aria-label="Close"
          onClick={onClose}>
          <XIcon />
        </Button>
      )}
    </p>
  );
}
