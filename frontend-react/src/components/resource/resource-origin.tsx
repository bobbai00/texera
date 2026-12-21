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

import { PageLink } from "@/components/layout/page-link";
import type { NamedResourceRef, Resource } from "@/lib/resource";
import { kindWord, resourcePage } from "./kinds";

/** A resource by its name, such as a chat or a project, which opens it where the app has a page for its kind. */
export function ResourceLink({ resource }: { resource: NamedResourceRef }) {
  const page = resourcePage(resource);
  if (!page) return resource.name;
  return (
    <PageLink
      page={page}
      className="font-medium underline underline-offset-2 hover:text-foreground">
      {resource.name}
    </PageLink>
  );
}

/**
 * Where a resource came from, in a few words: the chat or the session it was made in, or, when a chat, a session or a
 * project is how the resource reached the user, that it is shared with them through it. Nothing, for a resource made
 * in neither that reached the user no other way.
 */
export function ResourceOrigin({ resource }: { resource: Pick<Resource, "createdIn" | "sharedThrough"> }) {
  const { sharedThrough: through, createdIn } = resource;
  if (through) {
    return (
      <>
        Shared with you through the {kindWord(through.kind)} <ResourceLink resource={through} />
      </>
    );
  }
  if (!createdIn) return null;
  return (
    <>
      Made in the {kindWord(createdIn.kind)} <ResourceLink resource={createdIn} />
    </>
  );
}
