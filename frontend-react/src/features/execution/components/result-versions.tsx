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

import { useQuery } from "@tanstack/react-query";
import { useState } from "react";
import { ErrorAlert } from "@/components/feedback/error-alert";
import type { ResultVersion, WorkflowResult } from "@/components/resource/kept-results";
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from "@/components/ui/select";
import { resultOf } from "@/lib/execution/client";
import { formatDate, formatRows } from "@/lib/format";
import { resultVersionPage, resultVersionQuery } from "../api";
import { pageSize, ResultPages } from "./result-pages";
import { ResultView, type ResultViewProps } from "./result-view";

export interface ResultVersionsProps extends ResultViewProps {
  /** The result the workflow keeps for the output, with its versions, newest first, where it keeps one. */
  kept?: WorkflowResult;
}

/** The choice of the result as the execution shows it, in place of a version. */
const shownChoice = "shown";

/** A version as the list of them says it: its number, how much it holds, who executed it and when. */
const versionWords = ({ vno, visualization, rowCount, creatorName, createdAt }: ResultVersion) =>
  `v${vno} · ${visualization ? "Visualization" : formatRows(rowCount)} · ${creatorName} · ${formatDate(createdAt)}`;

/**
 * What a result's card holds: the result as the execution shows it (`ResultView`), and, for a result the workflow
 * keeps, its versions, newest first, each with how much it holds, who executed it and when, the rows of the one chosen
 * shown in place of the result. The version that holds the result shown is chosen first; where none does, the result
 * shown; and where nothing is shown, the newest version.
 */
export function ResultVersions({ kept, ...view }: ResultVersionsProps) {
  const [chosen, choose] = useState<number>();
  const shown = resultOf(view.snapshot.results, view.operatorId, view.port);
  const versions = kept?.versions ?? [];
  if (!kept || versions.length === 0) {
    return shown ? (
      <ResultView {...view} />
    ) : (
      <p className="p-3 text-sm text-muted-foreground">Nothing of it is kept yet.</p>
    );
  }
  const vno = chosen ?? shown?.version ?? (shown ? undefined : versions[0].vno);
  // The version that holds the result shown is shown as the execution shows it.
  const version = vno === shown?.version ? undefined : versions.find(each => each.vno === vno);
  return (
    <div className="flex size-full flex-col">
      <div className="border-b px-3 py-1.5">
        <Select
          value={vno === undefined ? shownChoice : String(vno)}
          onValueChange={value => choose(value === shownChoice ? undefined : Number(value))}>
          <SelectTrigger
            size="sm"
            aria-label="Version"
            className="max-w-full">
            <SelectValue />
          </SelectTrigger>
          <SelectContent
            position="popper"
            align="start">
            {shown && shown.version === undefined && <SelectItem value={shownChoice}>Shown on the canvas</SelectItem>}
            {versions.map(each => (
              <SelectItem
                key={each.vno}
                value={String(each.vno)}>
                <span className="truncate">{versionWords(each)}</span>
              </SelectItem>
            ))}
          </SelectContent>
        </Select>
      </div>
      <div className="min-h-0 flex-1">
        {version ? (
          <VersionRows
            rid={kept.id}
            version={version}
          />
        ) : (
          <ResultView {...view} />
        )}
      </div>
    </div>
  );
}

/** A version of a result the workflow keeps, read from the result service: its rows a page at a time, or its page. */
function VersionRows({ rid, version: { vno, visualization } }: { rid: number; version: ResultVersion }) {
  const { data: read, error } = useQuery(resultVersionQuery(rid, vno, visualization));
  if (error) return <ErrorAlert error={error} />;
  if (!read) return null;
  return (
    <div className="size-full overflow-auto">
      <ResultPages
        readPage={pageIndex => resultVersionPage(rid, vno, pageIndex, pageSize)}
        retried
        pagesKey={["resultVersion", rid, vno, "pages"]}
        result={{ ...read, revision: 0 }}
      />
    </div>
  );
}
