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

import { useMutation, useQuery, useQueryClient, useSuspenseQuery } from "@tanstack/react-query";
import { ChevronRightIcon, PackageIcon } from "lucide-react";
import type { ReactNode } from "react";
import { EmptyState } from "@/components/feedback/empty-state";
import { ErrorAlert } from "@/components/feedback/error-alert";
import { Page } from "@/components/layout/page";
import { PageLink } from "@/components/layout/page-link";
import { Section } from "@/components/layout/section";
import {
  type Environment,
  type EnvironmentBuild,
  type EnvironmentVersion,
  type EnvironmentVersionRef,
  resourceKey,
  resourceListKey,
} from "@/components/resource/api";
import { resourceKinds } from "@/components/resource/kinds";
import { ResourceActions } from "@/components/resource/resource-actions";
import { ResourcePageHeader } from "@/components/resource/resource-page-header";
import { VersionSelect } from "@/components/resource/version-select";
import { Alert, AlertDescription, AlertTitle } from "@/components/ui/alert";
import { Button } from "@/components/ui/button";
import { formatBytes, formatDate, formatTime } from "@/lib/format";
import { can } from "@/lib/resource";
import { addEnvironmentVersion, environmentDeletion, environmentQuery, environmentVersionsQuery } from "../api";
import { BuildStatusBadge } from "./build-status";
import { NewVersionDialog } from "./environment-dialogs";

export interface EnvironmentPageProps {
  environmentId: number;
  /** The version to show, by its number, as the address names it: the newest, for none or one it does not have. */
  version?: number;
  /** Shows a version, by its number, which the address then names. */
  onVersion: (version: number) => void;
  /** Leaves the page, once the environment is deleted. */
  onDeleted: () => void | Promise<void>;
}

/**
 * An environment's page: what it is and who has it, and one of its versions, the newest unless the address names
 * another: what it is based on, its Python, what it adds, and its builds, each with every package it runs with or why
 * it failed. Whoever may change it adds a version, or moves it to a newer version of what it is based on.
 */
export function EnvironmentPage({ environmentId, version, onVersion, onDeleted }: EnvironmentPageProps) {
  const { data: environment } = useSuspenseQuery(environmentQuery(environmentId));
  const { data: versions } = useSuspenseQuery(environmentVersionsQuery(environmentId));
  const shown = versions.find(each => each.number === version) ?? versions[0] ?? environment.latest;
  const isNewest = shown.number === environment.latest.number;
  const mayChange = can(environment, "edit");
  const showVersion = (added: EnvironmentVersion) => onVersion(added.number);

  return (
    <Page>
      <ResourcePageHeader
        resource={environment}
        details={environment.builtin && "Comes with Texera"}
        actions={
          <>
            {mayChange && (
              <NewVersionDialog
                environment={environment}
                onAdded={showVersion}
              />
            )}
            <ResourceActions
              resource={environment}
              deletion={environmentDeletion}
              onDeleted={onDeleted}
            />
          </>
        }
      />
      <Section
        title={isNewest ? `Version ${shown.number}, the newest` : `Version ${shown.number}`}
        actions={
          versions.length > 1 && (
            <VersionSelect
              versions={versions.map(each => ({
                id: each.number,
                vno: each.number,
                name: `Version ${each.number}`,
                createdAt: each.createdAt,
              }))}
              selectedId={shown.number}
              onSelect={onVersion}
            />
          )
        }>
        <div className="space-y-4">
          {isNewest && mayChange && shown.base && (
            <NewerBase
              environment={environment}
              base={shown.base}
              onAdded={showVersion}
            />
          )}
          <VersionFacts version={shown} />
        </div>
      </Section>
      <Section title="Builds">
        <Builds version={shown} />
      </Section>
    </Page>
  );
}

/** What a version is: what it is based on, its Python, what it adds, what it is built for, and who made it when. */
function VersionFacts({ version }: { version: EnvironmentVersion }) {
  const { base, python, requirements, gpu, createdAt, createdBy } = version;
  return (
    <dl className="space-y-1.5 text-sm">
      <Fact name="Based on">
        {base ? (
          <PageLink
            page={resourceKinds.environment.versionPage(base.id, base.version)}
            className="font-medium underline underline-offset-2 hover:text-primary">
            {base.name}, version {base.version}
          </PageLink>
        ) : (
          "Nothing: it brings Python itself"
        )}
      </Fact>
      <Fact name="Python">{python}</Fact>
      <Fact name="Adds">
        {requirements.length === 0 ? (
          "No packages of its own"
        ) : (
          <ul
            aria-label="Packages it adds"
            className="flex flex-wrap gap-1.5">
            {requirements.map(requirement => (
              <li
                key={requirement}
                className="rounded bg-muted px-1.5 py-0.5 font-mono text-xs">
                {requirement}
              </li>
            ))}
          </ul>
        )}
      </Fact>
      <Fact name="Built for">{gpu ? "CPUs and GPUs" : "CPUs"}</Fact>
      <Fact name="Made">
        {formatDate(createdAt)}
        {createdBy && ` by ${createdBy}`}
      </Fact>
    </dl>
  );
}

function Fact({ name, children }: { name: string; children: ReactNode }) {
  return (
    <div className="flex gap-3">
      <dt className="w-20 shrink-0 text-muted-foreground">{name}</dt>
      <dd className="min-w-0 flex-1 wrap-anywhere">{children}</dd>
    </div>
  );
}

/**
 * Says so when the environment that the newest version is based on has a newer version, and moves to it: a new version
 * that changes nothing else, which the catalog bases on the newest version of that environment.
 */
function NewerBase({
  environment,
  base,
  onAdded,
}: {
  environment: Environment;
  base: EnvironmentVersionRef;
  onAdded: (version: EnvironmentVersion) => void;
}) {
  const queryClient = useQueryClient();
  // What the user may no longer read says nothing here.
  const { data: based } = useQuery(environmentQuery(base.id));
  const move = useMutation({
    mutationFn: () => addEnvironmentVersion(environment.id, {}),
    onSuccess: async added => {
      await queryClient.invalidateQueries({ queryKey: resourceKey(environment) });
      await queryClient.invalidateQueries({ queryKey: resourceListKey("environment") });
      onAdded(added);
    },
  });
  if (!based || based.latest.number <= base.version) return null;
  const newest = based.latest.number;
  return (
    <Alert>
      <AlertTitle>
        {base.name} has a newer version, version {newest}
      </AlertTitle>
      <AlertDescription className="space-y-2">
        <p>
          This version is based on version {base.version}. A new version based on version {newest} keeps the packages
          this one adds.
        </p>
        <Button
          size="sm"
          variant="outline"
          disabled={move.isPending}
          onClick={() => move.mutate()}>
          Move to version {newest}
        </Button>
        <ErrorAlert error={move.error} />
      </AlertDescription>
    </Alert>
  );
}

/**
 * The builds of a version, those for the Python runtime this Texera runs first: what each runs on, how far it has
 * come, and every package it runs with once it is ready, or why it failed.
 */
function Builds({ version }: { version: EnvironmentVersion }) {
  if (version.builds.length === 0) {
    return (
      <EmptyState
        icon={PackageIcon}
        title="It has no builds"
        description="Texera builds each version for the Python runtime it runs, once the version is made."
      />
    );
  }
  const current = version.builds.filter(build => build.current);
  const earlier = version.builds.filter(build => !build.current);
  return (
    <div className="space-y-3">
      {current.length === 0 && (
        <p className="text-sm text-muted-foreground">
          It is not built yet for the Python runtime this Texera runs: a run that uses it waits for that build.
        </p>
      )}
      <ul
        aria-label="Builds"
        className="space-y-3">
        {[...current, ...earlier].map(build => (
          <BuildItem
            key={build.id}
            build={build}
          />
        ))}
      </ul>
    </div>
  );
}

/** How the hardware of a build reads. */
const hardwareLabels: Record<EnvironmentBuild["hardware"], string> = { CPU: "CPU", GPU: "GPU, with CUDA" };

function BuildItem({ build }: { build: EnvironmentBuild }) {
  const { status, hardware, arch, current, error, python, packages = [], size, createdAt, finishedAt } = build;
  const title = `${hardwareLabels[hardware]} · ${arch}`;
  return (
    <li
      aria-label={title}
      className="rounded-lg border bg-card p-3 text-sm">
      <div className="flex flex-wrap items-center gap-2">
        <span className="font-medium">{title}</span>
        <BuildStatusBadge status={status} />
        {!current && <span className="text-muted-foreground">For an earlier Python runtime of Texera</span>}
        <span className="ml-auto text-muted-foreground">
          {finishedAt === undefined
            ? `Asked for ${formatTime(createdAt)}`
            : `${status === "FAILED" ? "Failed" : "Ready"} ${formatTime(finishedAt)}`}
        </span>
      </div>
      {status === "PENDING" && (
        <p className="mt-1 text-muted-foreground">It waits for a builder, or for the build it stacks on.</p>
      )}
      {status === "BUILDING" && <p className="mt-1 text-muted-foreground">A builder is installing its packages.</p>}
      {status === "FAILED" && error && (
        <pre className="mt-2 max-h-64 overflow-auto rounded-md bg-muted p-2 font-mono text-xs whitespace-pre-wrap text-destructive">
          {error}
        </pre>
      )}
      {status === "READY" && (
        <details className="group mt-2">
          <summary className="flex cursor-pointer list-none items-center gap-1 text-muted-foreground [&::-webkit-details-marker]:hidden">
            <ChevronRightIcon
              aria-hidden
              className="size-4 shrink-0 transition-transform group-open:rotate-90"
            />
            Python {python}, {packages.length} {packages.length === 1 ? "package" : "packages"}
            {size !== undefined && `, ${formatBytes(size)}`}
          </summary>
          <ul
            aria-label="Packages it runs with"
            className="mt-2 columns-1 gap-6 font-mono text-xs sm:columns-2 lg:columns-3">
            {packages.map(each => (
              <li key={each}>{each}</li>
            ))}
          </ul>
        </details>
      )}
    </li>
  );
}
