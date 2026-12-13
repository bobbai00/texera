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

import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { PlusIcon, XIcon } from "lucide-react";
import { type FormEvent, useState } from "react";
import { ErrorAlert } from "@/components/feedback/error-alert";
import { type ComputingUnit, resourceListKey } from "@/components/resource/api";
import { useWorkingProject } from "@/components/resource/working-project";
import { Button } from "@/components/ui/button";
import {
  Dialog,
  DialogClose,
  DialogContent,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogTitle,
  DialogTrigger,
} from "@/components/ui/dialog";
import {
  Field,
  FieldDescription,
  FieldError,
  FieldGroup,
  FieldLabel,
  FieldLegend,
  FieldSet,
} from "@/components/ui/field";
import { Input } from "@/components/ui/input";
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from "@/components/ui/select";
import { formText } from "@/lib/form";
import { createComputingUnit, type NewUnit, type UnitOptions, unitOptionsQuery, type WorkerNodes } from "../api";

const typeNames: Record<ComputingUnit["type"], string> = {
  kubernetes: "On the cluster",
  local: "Somewhere else, at an address",
};

const limitNames = { cpu: "CPUs", memory: "Memory", gpu: "GPUs" } as const;
type Limit = keyof typeof limitNames;

/** A row of worker nodes as the form holds it: how many as typed, which may be nothing yet. */
type WorkerRow = Omit<WorkerNodes, "count"> & { count: string };

/** How many nodes a row has, if it says a whole number of one or more. */
function countOf(row: WorkerRow): number | undefined {
  const count = Number(row.count);
  return row.count.trim() !== "" && Number.isInteger(count) && count >= 1 ? count : undefined;
}

/** The button that makes a computing unit, with the form that says what it is to be. */
export function CreateUnitDialog() {
  const [open, setOpen] = useState(false);
  return (
    <Dialog
      open={open}
      onOpenChange={setOpen}>
      <DialogTrigger asChild>
        <Button>
          <PlusIcon />
          New computing unit
        </Button>
      </DialogTrigger>
      <DialogContent>{open && <CreateUnitForm onCreated={() => setOpen(false)} />}</DialogContent>
    </Dialog>
  );
}

function CreateUnitForm({ onCreated }: { onCreated: () => void }) {
  const queryClient = useQueryClient();
  const { data: options, error: optionsError } = useQuery(unitOptionsQuery());
  const [type, setType] = useState<ComputingUnit["type"]>();
  const [limits, setLimits] = useState<{ cpu?: string; memory?: string; gpu?: string }>({});
  const [workers, setWorkers] = useState<WorkerRow[]>([]);
  // A unit made here goes into the project the user works in.
  const working = useWorkingProject();
  const create = useMutation({
    mutationFn: (unit: NewUnit) => createComputingUnit(unit, working?.id),
    onSuccess: async () => {
      await queryClient.invalidateQueries({ queryKey: resourceListKey("computing-unit") });
      onCreated();
    },
  });
  const chosenType = type ?? options?.types.at(0);
  const chosen = {
    cpu: limits.cpu ?? options?.cpu.at(0),
    memory: limits.memory ?? options?.memory.at(0),
    gpu: limits.gpu ?? options?.gpu.at(0),
  };
  const workerCount = workers.reduce((sum, row) => sum + (countOf(row) ?? 0), 0);
  const rowWithoutCount = workers.some(row => countOf(row) === undefined);
  const tooManyWorkers = options !== undefined && workerCount > options.maxWorkers;

  function submit(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    const form = new FormData(event.currentTarget);
    const name = formText(form, "name").trim();
    if (!name || !chosenType) return;
    const unit: NewUnit =
      chosenType === "kubernetes"
        ? {
            type: "kubernetes",
            name,
            cpu: chosen.cpu ?? "",
            memory: chosen.memory ?? "",
            gpu: chosen.gpu ?? "0",
            workers: workers.map(row => ({ ...row, count: countOf(row) ?? 1 })),
          }
        : { type: "local", name, uri: formText(form, "uri").trim() };
    create.mutate(unit);
  }

  return (
    <form
      className="space-y-4"
      onSubmit={submit}>
      <DialogHeader>
        <DialogTitle>New computing unit</DialogTitle>
        <DialogDescription>Workflows are executed on it.</DialogDescription>
      </DialogHeader>
      <ErrorAlert error={optionsError ?? create.error} />
      <FieldGroup>
        <Field>
          <FieldLabel htmlFor="unit-name">Name</FieldLabel>
          <Input
            id="unit-name"
            name="name"
            required
            maxLength={128}
            defaultValue="My computing unit"
          />
        </Field>
        {options && options.types.length > 1 && (
          <Field>
            <FieldLabel htmlFor="unit-type">Where it runs</FieldLabel>
            <Select
              value={chosenType}
              onValueChange={value => setType(value as ComputingUnit["type"])}>
              <SelectTrigger id="unit-type">
                <SelectValue />
              </SelectTrigger>
              <SelectContent position="popper">
                {options.types.map(each => (
                  <SelectItem
                    key={each}
                    value={each}>
                    {typeNames[each]}
                  </SelectItem>
                ))}
              </SelectContent>
            </Select>
          </Field>
        )}
        {chosenType === "kubernetes" && options && (
          <div className="grid grid-cols-3 gap-3">
            {(["cpu", "memory", "gpu"] as const).map(limit => (
              <LimitField
                key={limit}
                id={`unit-${limit}`}
                limit={limit}
                options={options}
                value={chosen[limit]}
                onChange={value => setLimits({ ...limits, [limit]: value })}
              />
            ))}
          </div>
        )}
        {chosenType === "kubernetes" && options && options.maxWorkers > 0 && (
          <FieldSet>
            <FieldLegend variant="label">Worker nodes</FieldLegend>
            <FieldDescription>
              Nodes beside the main one, up to {options.maxWorkers}. The workers of an operator are spread across every
              node, and an operator that runs on a GPU runs on the nodes that have one.
            </FieldDescription>
            {workers.map((row, index) => {
              const change = (changed: Partial<WorkerRow>) =>
                setWorkers(workers.map((each, at) => (at === index ? { ...each, ...changed } : each)));
              return (
                <div
                  // Rows are only added at the end and removed: a row's place names it.
                  key={index}
                  role="group"
                  aria-label={`Worker nodes, row ${index + 1}`}
                  className="grid grid-cols-[4.5rem_repeat(3,minmax(0,1fr))_auto] items-end gap-2">
                  <Field>
                    <FieldLabel htmlFor={`workers-${index}-count`}>How many</FieldLabel>
                    <Input
                      id={`workers-${index}-count`}
                      type="number"
                      min={1}
                      max={options.maxWorkers}
                      value={row.count}
                      onChange={event => change({ count: event.target.value })}
                    />
                  </Field>
                  {(["cpu", "memory", "gpu"] as const).map(limit => (
                    <LimitField
                      key={limit}
                      id={`workers-${index}-${limit}`}
                      limit={limit}
                      options={options}
                      value={row[limit]}
                      onChange={value => change({ [limit]: value })}
                    />
                  ))}
                  <Button
                    type="button"
                    variant="ghost"
                    size="icon"
                    aria-label={`Remove row ${index + 1} of worker nodes`}
                    onClick={() => setWorkers(workers.filter((_, at) => at !== index))}>
                    <XIcon />
                  </Button>
                </div>
              );
            })}
            {rowWithoutCount && <FieldError>Each row has one worker node or more.</FieldError>}
            {tooManyWorkers && <FieldError>A unit may have up to {options.maxWorkers} worker nodes.</FieldError>}
            <div>
              <Button
                type="button"
                variant="outline"
                size="sm"
                disabled={workerCount >= options.maxWorkers}
                onClick={() =>
                  // Each like the main node, but with no GPU until one is chosen.
                  setWorkers([
                    ...workers,
                    { count: "1", cpu: chosen.cpu ?? "", memory: chosen.memory ?? "", gpu: options.gpu.at(0) ?? "0" },
                  ])
                }>
                <PlusIcon />
                Add worker nodes
              </Button>
            </div>
          </FieldSet>
        )}
        {chosenType === "local" && (
          <Field>
            <FieldLabel htmlFor="unit-uri">Address</FieldLabel>
            <Input
              id="unit-uri"
              name="uri"
              required
              defaultValue={`${window.location.origin}/wsapi`}
            />
            <FieldDescription>Where the unit's engine listens for workflows.</FieldDescription>
          </Field>
        )}
      </FieldGroup>
      <DialogFooter>
        <DialogClose asChild>
          <Button variant="outline">Cancel</Button>
        </DialogClose>
        <Button
          type="submit"
          disabled={!options || create.isPending || tooManyWorkers || rowWithoutCount}>
          {create.isPending ? "Making it…" : "Make it"}
        </Button>
      </DialogFooter>
    </form>
  );
}

/** A choice of one of a node's limits, among those the deployment offers. */
function LimitField({
  id,
  limit,
  options,
  value,
  onChange,
}: {
  id: string;
  limit: Limit;
  options: UnitOptions;
  value: string | undefined;
  onChange: (value: string) => void;
}) {
  return (
    <Field>
      <FieldLabel htmlFor={id}>{limitNames[limit]}</FieldLabel>
      <Select
        value={value}
        onValueChange={onChange}>
        <SelectTrigger id={id}>
          <SelectValue />
        </SelectTrigger>
        <SelectContent position="popper">
          {options[limit].map(each => (
            <SelectItem
              key={each}
              value={each}>
              {each}
            </SelectItem>
          ))}
        </SelectContent>
      </Select>
    </Field>
  );
}
