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
import Markdown from "react-markdown";
import remarkGfm from "remark-gfm";

export interface MarkdownViewProps {
  /** What assistive technology calls the text. */
  label: string;
  text: string;
  /** Whether it keeps room around itself, as where nothing around it does, such as a file's preview. */
  padded?: boolean;
}

/**
 * Markdown formatted as it is meant to be read, with GitHub's tables, task lists and struck-out text, in the app's
 * colors (`.prose` in globals.css). HTML written in the text is shown as text, never run. A link opens in a new tab.
 */
export function MarkdownView({ label, text, padded = true }: MarkdownViewProps) {
  return (
    <article
      aria-label={label}
      className={cn("prose max-w-none", padded && "px-6 py-5")}>
      <Markdown
        remarkPlugins={[remarkGfm]}
        components={{
          a: ({ href, children }) => (
            <a
              href={href}
              target="_blank"
              rel="noreferrer">
              {children}
            </a>
          ),
        }}>
        {text}
      </Markdown>
    </article>
  );
}
