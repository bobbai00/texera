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
import { useEffect, useMemo, useState, useSyncExternalStore } from "react";
import { type ComputingUnit, computingUnitListQuery } from "@/components/resource/api";
import { useStoredState } from "@/components/use-stored-state";
import { activeStates, ExecutionClient, type ExecutionSnapshot } from "@/lib/execution/client";
import { can } from "@/lib/resource";
import { executionStateQuery, openExecutionPollMs, type Warehouse, warehouseListQuery, type Warehouses } from "./api";
import { type RecordedExecution, useRecordedExecution } from "./recorded";

/** A workflow's execution on the computing unit that is chosen for it. */
export interface Execution {
  /** The units the user may execute on. */
  units: ComputingUnit[];
  /** The unit the workflow is executed on, if one is chosen and can be used. */
  unit: ComputingUnit | undefined;
  chooseUnit: (unitId: number) => void;
  /** The user's warehouses, on a deployment that has them, and the one the next execution keeps its results in. */
  warehouses: Warehouse[];
  warehouse: Warehouse | undefined;
  chooseWarehouse: (warehouseId: number) => void;
  /**
   * Whether the deployment keeps each execution's results in a warehouse and the user has none, so that nothing
   * can be executed: the service would refuse it.
   */
  warehouseMissing: boolean;
  /** The connection to the unit, once a unit is chosen. Starting, stopping and paging results go through it. */
  client: ExecutionClient | undefined;
  /** The execution to show: the one on the unit, or else the user's last one as it is recorded. */
  snapshot: ExecutionSnapshot;
  /**
   * The last execution the user started, as it is recorded, when that is the one shown, because the unit shows
   * none. Its results are read from where it keeps them, not through the unit.
   */
  recorded?: RecordedExecution;
  /**
   * Whether the Dashboard service has closed the execution shown, once it ended: what it kept is counted then, and
   * becomes a version of each result the workflow keeps (ExecutionCloser), a moment after its unit said it ended.
   */
  closed: boolean;
}

/**
 * Whether the execution shown is under way on the unit, which can be asked to pause, resume or stop it. One that
 * its unit does not show is the Dashboard service's to tell of, and the unit may be asked to start another.
 */
export const underWayOnUnit = ({ state, followedAtDashboard }: ExecutionSnapshot) =>
  activeStates.has(state) && !followedAtDashboard;

/**
 * Why nothing can be executed now, whatever the workflow holds, if anything keeps it from being: the first of the
 * reasons, in one order, what the user must do coming before what passes by itself. There is no unit to execute on;
 * the deployment keeps each execution's results in a warehouse and the user has none, so the service would refuse
 * it; the unit has not yet told the socket all it holds; or the unit is busy with an execution.
 */
export function unitProblem({
  client,
  snapshot,
  warehouseMissing,
}: Pick<Execution, "client" | "snapshot" | "warehouseMissing">): string | undefined {
  if (!client) return "Start a computing unit to execute.";
  if (warehouseMissing) return "This deployment keeps each execution's results in a warehouse: create one first.";
  // Until the unit has told the socket all it holds, a start would be taken over by the execution it tells of then:
  // one it held before would be shown in place of the one asked for, and the service's answer to the start ignored.
  if (!snapshot.connected || !snapshot.settled) return "Connecting to the computing unit…";
  if (underWayOnUnit(snapshot)) return "An execution is under way.";
  return undefined;
}

const noSnapshot: ExecutionSnapshot = {
  connected: false,
  settled: false,
  state: "Uninitialized",
  followedAtDashboard: false,
  operators: {},
  results: {},
  errors: [],
  console: {},
};
const never = () => () => {};
/** The warehouses until the deployment says whether it has them. */
const noWarehouses: Warehouses = { required: false, warehouses: [] };

/** Where the unit last chosen for a workflow is remembered in this browser. */
const unitKey = (workflowId: number) => `computing-unit-of-workflow-${workflowId}`;

/**
 * Follows the execution of a workflow. The unit is the one last chosen for the workflow in this browser, or
 * else the first one that is running; the connection to it stays open while the page is. Once the unit has said
 * that it holds no execution of the workflow, and with no unit, the last execution the user started is shown as it
 * is recorded: a unit keeps an execution only while someone watches it, and a little longer.
 */
export function useExecution(workflowId: number): Execution {
  const { data: units = [], isPending: unitsPending } = useQuery(computingUnitListQuery());
  const [chosenId, chooseUnit] = useStoredState(unitKey(workflowId), kept =>
    typeof kept === "number" ? kept : undefined
  );
  // A workflow is executed on a unit that is running and that the user may change.
  const usable = units.filter(unit => unit.status === "Running" && can(unit, "edit"));
  const unit = usable.find(candidate => candidate.id === chosenId) ?? usable.at(0);
  const unitId = unit?.id;

  const client = useMemo(
    () => (unitId === undefined ? undefined : new ExecutionClient(workflowId, unitId)),
    [workflowId, unitId]
  );
  useEffect(() => {
    client?.connect();
    return () => client?.close();
  }, [client]);
  const onUnit = useSyncExternalStore(client?.subscribe ?? never, client?.snapshot ?? (() => noSnapshot));
  // The last execution a unit showed here: the record may know of none as new, until it is asked again.
  const [lastOnUnit, setLastOnUnit] = useState<number>();
  if (onUnit.executionId !== undefined && onUnit.executionId !== lastOnUnit) setLastOnUnit(onUnit.executionId);
  // The state of no execution: what a unit that holds none says, and all there is to say without a unit. A start
  // that failed before any unit took it is not that: it shows why.
  const none = onUnit.state === "Uninitialized" && onUnit.executionId === undefined && onUnit.errors.length === 0;
  // Whether the unit holds no execution, as far as it is known. An execution it names, and a start, are known at
  // once. That it holds none is known only once it has said all it holds: it tells a socket that opens the state of
  // no execution first, whatever it holds. Until then what was known before stands, so that the record is not asked
  // in place of an execution the unit is about to name, and is not put away for a moment either. Before a unit's
  // first word nothing is known, and nothing is shown.
  const [known, setKnown] = useState({ client, holdsNone: false });
  const before = known.client === client && known.holdsNone;
  const holdsNone = none && (onUnit.settled || before);
  if (known.client !== client || known.holdsNone !== holdsNone) setKnown({ client, holdsNone });
  // Without a unit there is none to wait for, once the units are known: one of them may be the workflow's.
  const fromRecord = client ? holdsNone : none && !unitsPending;
  const recorded = useRecordedExecution(workflowId, fromRecord, lastOnUnit);
  const snapshot = useMemo(
    (): ExecutionSnapshot =>
      recorded
        ? {
            ...onUnit,
            state: recorded.state,
            operators: recorded.operators,
            results: recorded.results,
            errors: recorded.errors,
            // It is the services' word, not the unit's: the unit cannot be asked to pause or stop it, and may be
            // asked to start another.
            followedAtDashboard: true,
          }
        : onUnit,
    [onUnit, recorded]
  );

  // The execution shown, once it ended, is asked after until the Dashboard service has closed it.
  const shownId = recorded?.id ?? snapshot.executionId;
  const ended = shownId !== undefined && !activeStates.has(snapshot.state);
  const { data: standing } = useQuery({
    ...executionStateQuery(shownId ?? 0),
    enabled: ended,
    refetchInterval: query => (query.state.data?.open === false ? false : openExecutionPollMs),
  });

  const { data: { required, warehouses } = noWarehouses } = useQuery(warehouseListQuery());
  const [warehouseId, setWarehouseId] = useState<number>();
  const warehouse = warehouses.find(candidate => candidate.id === warehouseId) ?? warehouses.at(0);

  return {
    units: usable,
    unit,
    chooseUnit,
    warehouses,
    warehouse,
    chooseWarehouse: setWarehouseId,
    warehouseMissing: required && warehouses.length === 0,
    client,
    snapshot,
    recorded,
    closed: ended && standing?.open === false,
  };
}
