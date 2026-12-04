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

import { useMutation, useQueryClient } from "@tanstack/react-query";
import { useNavigate } from "@tanstack/react-router";
import { type FormEvent, type ReactNode, useId, useState } from "react";
import { ErrorAlert } from "@/components/feedback/error-alert";
import { resourceListKey } from "@/components/resource/api";
import { chooseWorkingProject } from "@/components/resource/working-project";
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
import { Field, FieldError, FieldGroup, FieldLabel } from "@/components/ui/field";
import { Input } from "@/components/ui/input";
import { Textarea } from "@/components/ui/textarea";
import { formText } from "@/lib/form";
import { createProject } from "../api";

export interface NewProjectDialogProps {
  /** The button that opens the dialog. */
  children?: ReactNode;
  /** Whether the dialog is open, for a place that opens it in another way, such as a menu. Without it, the button decides. */
  open?: boolean;
  onOpenChange?: (open: boolean) => void;
}

/**
 * The dialog that makes a project. The user works in the new project at once, and its page opens, where they share
 * it with the people they work with.
 */
export function NewProjectDialog({ children, open, onOpenChange }: NewProjectDialogProps) {
  const [opened, setOpened] = useState(false);
  const isOpen = open ?? opened;
  const setOpen = onOpenChange ?? setOpened;
  return (
    <Dialog
      open={isOpen}
      onOpenChange={setOpen}>
      {children && <DialogTrigger asChild>{children}</DialogTrigger>}
      <DialogContent>
        <DialogHeader>
          <DialogTitle>New project</DialogTitle>
          <DialogDescription>
            A project holds one piece of work. Everyone you share it with reaches everything in it.
          </DialogDescription>
        </DialogHeader>
        {/* The dialog renders the form only while it is open, so the form starts empty every time. */}
        <NewProjectForm onCreated={() => setOpen(false)} />
      </DialogContent>
    </Dialog>
  );
}

function NewProjectForm({ onCreated }: { onCreated: () => void }) {
  const nameId = useId();
  const descriptionId = useId();
  const navigate = useNavigate();
  const queryClient = useQueryClient();
  const [nameError, setNameError] = useState<string>();
  const create = useMutation({
    mutationFn: createProject,
    onSuccess: async project => {
      await chooseWorkingProject(queryClient, { kind: "project", id: project.id, name: project.name });
      await queryClient.invalidateQueries({ queryKey: resourceListKey("project") });
      onCreated();
      await navigate({ to: "/projects/$projectId", params: { projectId: project.id } });
    },
  });

  function handleSubmit(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    const form = new FormData(event.currentTarget);
    const name = formText(form, "name");
    setNameError(name === "" ? "Enter a name." : undefined);
    // A name that is refused here was not sent, so what the server said about the last one no longer applies.
    if (name === "") create.reset();
    else create.mutate({ name, description: formText(form, "description") });
  }

  return (
    <form
      noValidate
      onSubmit={handleSubmit}>
      <FieldGroup>
        <Field data-invalid={nameError !== undefined}>
          <FieldLabel htmlFor={nameId}>Name</FieldLabel>
          <Input
            id={nameId}
            name="name"
            required
            maxLength={256}
            aria-invalid={nameError !== undefined}
          />
          <FieldError>{nameError}</FieldError>
        </Field>
        <Field>
          <FieldLabel htmlFor={descriptionId}>Description</FieldLabel>
          <Textarea
            id={descriptionId}
            name="description"
          />
        </Field>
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
