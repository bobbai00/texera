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
import { Tabs, TabsContent, TabsList, TabsTrigger } from "@/components/ui/tabs";
import { resultOf } from "@/lib/execution/client";
import { formatDate, formatRows } from "@/lib/format";
import { resultVersionPage, resultVersionQuery } from "../api";
import { ResultHistory } from "./result-history";
import { pageSize, ResultPages } from "./result-pages";
import { ResultView, type ResultViewProps } from "./result-view";

export interface ResultVersionsProps extends ResultViewProps {
  /** The result the workflow keeps for the output, with its versions, newest first, where it keeps one. */
  kept?: WorkflowResult;
  /** The workflow the result is of, whose executions' records say where it came from. */
  workflowId: number;
  /** The name of each operator on the canvas, by its id. */
  operatorNames: Record<string, string>;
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
 * shown; and where nothing is shown, the newest version. Beside it, on a tab of its own, is the history of what is
 * shown: the record of the execution that made it, and back, run by run, the records of what made what it read.
 */
export function ResultVersions({ kept, workflowId, operatorNames, ...view }: ResultVersionsProps) {
  const [chosen, choose] = useState<number>();
  const shown = resultOf(view.snapshot.results, view.operatorId, view.port);
  const versions = kept?.versions ?? [];
  if (!shown && versions.length === 0) {
    return <p className="p-3 text-sm text-muted-foreground">Nothing of it is kept yet.</p>;
  }
  const vno = chosen ?? shown?.version ?? (shown ? undefined : versions[0].vno);
  // The version that holds the result shown is shown as the execution shows it.
  const version = vno === shown?.version ? undefined : versions.find(each => each.vno === vno);
  // The execution that made what is shown: the version chosen, or the result shown, read from an earlier execution
  // that kept it, from the user's last, or from the one shown.
  const executionId = version
    ? version.executionId
    : (shown?.earlier?.executionId ?? view.recorded?.id ?? view.snapshot.executionId);
  return (
    <Tabs
      defaultValue="result"
      className="size-full gap-0">
      <TabsList
        variant="line"
        className="w-full justify-start border-b px-3">
        <TabsTrigger
          value="result"
          className="flex-none">
          Result
        </TabsTrigger>
        <TabsTrigger
          value="history"
          className="flex-none">
          History
        </TabsTrigger>
      </TabsList>
      <TabsContent
        value="result"
        className="flex min-h-0 flex-col">
        {versions.length > 0 && (
          <VersionChoice
            versions={versions}
            vno={vno}
            shownUnkept={shown !== undefined && shown.version === undefined}
            onChoose={choose}
          />
        )}
        <div className="min-h-0 flex-1">
          {version && kept ? (
            <VersionRows
              rid={kept.id}
              version={version}
            />
          ) : (
            <ResultView {...view} />
          )}
        </div>
      </TabsContent>
      <TabsContent
        value="history"
        className="min-h-0 overflow-auto p-3">
        {executionId === undefined ? (
          <p className="text-sm text-muted-foreground">The execution that made it is gone, and its record with it.</p>
        ) : (
          <ResultHistory
            key={executionId}
            workflowId={workflowId}
            executionId={executionId}
            operatorId={view.operatorId}
            operatorNames={operatorNames}
          />
        )}
      </TabsContent>
    </Tabs>
  );
}

interface VersionChoiceProps {
  versions: ResultVersion[];
  /** The version chosen, or none for the result shown on the canvas. */
  vno: number | undefined;
  /** Whether the canvas shows the result as no version holds it, which is then a choice of its own. */
  shownUnkept: boolean;
  onChoose: (vno: number | undefined) => void;
}

/** The choice among a kept result's versions, newest first, and the result shown, where no version holds it. */
function VersionChoice({ versions, vno, shownUnkept, onChoose }: VersionChoiceProps) {
  return (
    <div className="border-b px-3 py-1.5">
      <Select
        value={vno === undefined ? shownChoice : String(vno)}
        onValueChange={value => onChoose(value === shownChoice ? undefined : Number(value))}>
        <SelectTrigger
          size="sm"
          aria-label="Version"
          className="max-w-full">
          <SelectValue />
        </SelectTrigger>
        <SelectContent
          position="popper"
          align="start">
          {shownUnkept && <SelectItem value={shownChoice}>Shown on the canvas</SelectItem>}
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
