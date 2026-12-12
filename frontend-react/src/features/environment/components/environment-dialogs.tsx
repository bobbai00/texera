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

import { useInfiniteQuery, useMutation, useQueryClient } from "@tanstack/react-query";
import { useNavigate } from "@tanstack/react-router";
import { PlusIcon } from "lucide-react";
import { type FormEvent, useId, useState } from "react";
import { ErrorAlert } from "@/components/feedback/error-alert";
import {
  type Environment,
  type EnvironmentVersion,
  resourceKey,
  resourceListKey,
  resourceListQuery,
} from "@/components/resource/api";
import { useWorkingProject } from "@/components/resource/working-project";
import { Button } from "@/components/ui/button";
import { Checkbox } from "@/components/ui/checkbox";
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
import { Field, FieldDescription, FieldError, FieldGroup, FieldLabel } from "@/components/ui/field";
import { Input } from "@/components/ui/input";
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from "@/components/ui/select";
import { Textarea } from "@/components/ui/textarea";
import { formText } from "@/lib/form";
import { addEnvironmentVersion, createEnvironment, type NewVersion, requirementsIn } from "../api";

/** The "New environment" button and its dialog. A new environment opens on its own page, where its builds show. */
export function NewEnvironmentDialog() {
  return (
    <Dialog>
      <DialogTrigger asChild>
        <Button>
          <PlusIcon />
          New environment
        </Button>
      </DialogTrigger>
      <DialogContent className="sm:max-w-xl">
        <DialogHeader>
          <DialogTitle>New environment</DialogTitle>
          <DialogDescription>
            It has the packages of the environment it is based on and the ones you add. Texera builds it once it is
            made.
          </DialogDescription>
        </DialogHeader>
        {/* The dialog renders the form only while it is open, so the form starts empty every time. */}
        <NewEnvironmentForm />
      </DialogContent>
    </Dialog>
  );
}

function NewEnvironmentForm() {
  const ids = { name: useId(), description: useId() };
  const navigate = useNavigate();
  const queryClient = useQueryClient();
  // An environment made here goes into the project the user works in.
  const working = useWorkingProject();
  // Default's newest version, until another is chosen.
  const [base, setBase] = useState<number>();
  const [nameError, setNameError] = useState<string>();
  const create = useMutation({
    mutationFn: createEnvironment,
    onSuccess: async ({ id }) => {
      await queryClient.invalidateQueries({ queryKey: resourceListKey("environment") });
      await navigate({ to: "/environments/$environmentId", params: { environmentId: id } });
    },
  });

  function handleSubmit(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    const form = new FormData(event.currentTarget);
    // The catalog trims the name before it checks it, and so does the form.
    const name = formText(form, "name").trim();
    const problem = name === "" ? "Enter a name." : undefined;
    setNameError(problem);
    // A name that is refused here was not sent, so what the catalog said about the last one no longer applies.
    if (problem) create.reset();
    else
      create.mutate({
        name,
        description: formText(form, "description").trim(),
        base,
        requirements: requirementsIn(formText(form, "requirements")),
        // The checkbox sends "on" only when it is checked.
        gpu: form.get("gpu") === "on",
        project: working?.id,
      });
  }

  return (
    <form
      noValidate
      onSubmit={handleSubmit}>
      <FieldGroup>
        <Field data-invalid={nameError !== undefined}>
          <FieldLabel htmlFor={ids.name}>Name</FieldLabel>
          <Input
            id={ids.name}
            name="name"
            required
            aria-invalid={nameError !== undefined}
          />
          <FieldError>{nameError}</FieldError>
        </Field>
        <Field>
          <FieldLabel htmlFor={ids.description}>Description</FieldLabel>
          <Textarea
            id={ids.description}
            name="description"
          />
        </Field>
        <BaseField
          value={base}
          onChange={setBase}
        />
        <RequirementsField />
        <GpuField />
        <ErrorAlert error={create.error} />
      </FieldGroup>
      <DialogFooter className="mt-5">
        <DialogClose asChild>
          <Button variant="outline">Cancel</Button>
        </DialogClose>
        <Button
          type="submit"
          disabled={create.isPending}>
          Create
        </Button>
      </DialogFooter>
    </form>
  );
}

export interface NewVersionDialogProps {
  /** An environment the user may change. */
  environment: Environment;
  /** Shows the version that was added, once it is. */
  onAdded: (version: EnvironmentVersion) => void;
}

/**
 * The "New version" button of an environment and its dialog, which starts from its newest version. A version never
 * changes, so what is changed here is a new version, which Texera builds.
 */
export function NewVersionDialog({ environment, onAdded }: NewVersionDialogProps) {
  const [open, setOpen] = useState(false);
  return (
    <Dialog
      open={open}
      onOpenChange={setOpen}>
      <DialogTrigger asChild>
        <Button variant="outline">New version</Button>
      </DialogTrigger>
      <DialogContent className="sm:max-w-xl">
        <DialogHeader>
          <DialogTitle>New version of {environment.name}</DialogTitle>
          <DialogDescription>
            A version never changes: what you change here makes version {environment.latest.number + 1}, which Texera
            builds.
          </DialogDescription>
        </DialogHeader>
        <NewVersionForm
          environment={environment}
          onAdded={version => {
            setOpen(false);
            onAdded(version);
          }}
        />
      </DialogContent>
    </Dialog>
  );
}

function NewVersionForm({ environment, onAdded }: NewVersionDialogProps) {
  const pythonId = useId();
  const queryClient = useQueryClient();
  const { latest } = environment;
  // Default is based on nothing: its versions say which Python they bring instead.
  const isDefault = latest.base === undefined;
  const [base, setBase] = useState(latest.base?.id);
  const add = useMutation({
    mutationFn: (version: NewVersion) => addEnvironmentVersion(environment.id, version),
    onSuccess: async version => {
      // The environment's newest version and its versions load again, and so do the lists that show them.
      await queryClient.invalidateQueries({ queryKey: resourceKey(environment) });
      await queryClient.invalidateQueries({ queryKey: resourceListKey("environment") });
      onAdded(version);
    },
  });

  function handleSubmit(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    const form = new FormData(event.currentTarget);
    add.mutate({
      // Left out, the base moves to the newest version of the environment it is based on now.
      ...(base !== latest.base?.id && { base }),
      requirements: requirementsIn(formText(form, "requirements")),
      gpu: form.get("gpu") === "on",
      ...(isDefault && { python: formText(form, "python").trim() }),
    });
  }

  return (
    <form
      noValidate
      onSubmit={handleSubmit}>
      <FieldGroup>
        {isDefault ? (
          <Field>
            <FieldLabel htmlFor={pythonId}>Python</FieldLabel>
            <Input
              id={pythonId}
              name="python"
              defaultValue={latest.python}
            />
            <FieldDescription>
              As uv names it, such as 3.12. Every environment based on this version runs it.
            </FieldDescription>
          </Field>
        ) : (
          <BaseField
            value={base}
            onChange={setBase}
            except={environment.id}
          />
        )}
        <RequirementsField defaultValue={latest.requirements.join("\n")} />
        <GpuField defaultChecked={latest.gpu} />
        <ErrorAlert error={add.error} />
      </FieldGroup>
      <DialogFooter className="mt-5">
        <DialogClose asChild>
          <Button variant="outline">Cancel</Button>
        </DialogClose>
        <Button
          type="submit"
          disabled={add.isPending}>
          Add version
        </Button>
      </DialogFooter>
    </form>
  );
}

/**
 * The environment a new environment or version is based on, at its newest version: any the user may use but `except`,
 * by name. None chosen is Default.
 */
function BaseField({
  value,
  onChange,
  except,
}: {
  value: number | undefined;
  onChange: (id: number) => void;
  except?: number;
}) {
  const id = useId();
  // Every environment the user may use, whichever project they work in.
  const { data } = useInfiniteQuery(resourceListQuery({ kind: "environment", orderBy: "NameAsc" }));
  const choices = (data?.pages.flatMap(page => page.resources) ?? []).filter(each => each.id !== except);
  return (
    <Field>
      <FieldLabel htmlFor={id}>Based on</FieldLabel>
      <Select
        value={value === undefined ? "" : String(value)}
        onValueChange={chosen => onChange(Number(chosen))}>
        <SelectTrigger id={id}>
          <SelectValue placeholder="Default" />
        </SelectTrigger>
        <SelectContent>
          {choices.map(each => (
            <SelectItem
              key={each.id}
              value={String(each.id)}>
              {each.name}
            </SelectItem>
          ))}
        </SelectContent>
      </Select>
      <FieldDescription>Its packages come with these, at its newest version.</FieldDescription>
    </Field>
  );
}

/** What a new environment or version adds, one requirement a line. */
function RequirementsField({ defaultValue }: { defaultValue?: string }) {
  const id = useId();
  return (
    <Field>
      <FieldLabel htmlFor={id}>Packages it adds</FieldLabel>
      <Textarea
        id={id}
        name="requirements"
        rows={6}
        spellCheck={false}
        defaultValue={defaultValue}
        placeholder={"nltk==3.9.1\npandas>=2.2"}
        className="font-mono"
      />
      <FieldDescription>
        One a line: a package's name, then nothing, or ==, &gt;= or &lt;= and a version.
      </FieldDescription>
    </Field>
  );
}

/** Whether a new environment or version is built for GPUs as well as for CPUs. */
function GpuField({ defaultChecked = false }: { defaultChecked?: boolean }) {
  const id = useId();
  return (
    <Field orientation="horizontal">
      <Checkbox
        id={id}
        name="gpu"
        defaultChecked={defaultChecked}
      />
      <FieldLabel htmlFor={id}>Build it for GPUs too</FieldLabel>
    </Field>
  );
}
