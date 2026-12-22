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

import type { LineageResult } from "@/components/resource/catalog";
import { ResultHistory } from "@/features/execution/components/result-history";

/**
 * Where a result on a lineage page came from, run by run, by the workflow whose execution kept it. Two features meet
 * here, the lineage, which draws what executions kept, and the execution, which reads what they recorded: the pages
 * that draw a lineage give it this.
 */
export function lineageResultHistory(result: LineageResult, workflow: number) {
  return (
    <ResultHistory
      workflowId={workflow}
      executionId={result.eid}
      operatorId={result.operatorId}
    />
  );
}
