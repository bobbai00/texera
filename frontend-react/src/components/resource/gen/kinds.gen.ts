// Generated from the Texera API contract (api/) by api/scripts/generate-tables.ts. Do not edit.

import type { KindPlural, ResourceKind } from "./types.gen";

/** One kind of resource, as the contract says with x-texera-kind. */
export interface Kind {
  /** The kind as a resource says it. */
  kind: ResourceKind;
  /** The kind as a path names it. */
  plural: KindPlural;
  /** Whether the kind keeps versions. */
  versioned: boolean;
}

/** Every kind, in the contract's order. */
export const KINDS: readonly Kind[] = [
  { kind: "workflow", plural: "workflows", versioned: true },
  { kind: "dataset", plural: "datasets", versioned: true },
  { kind: "model", plural: "models", versioned: true },
  { kind: "computing-unit", plural: "computing-units", versioned: false },
  { kind: "warehouse", plural: "warehouses", versioned: false },
  { kind: "environment", plural: "environments", versioned: true },
  { kind: "execution", plural: "executions", versioned: false },
  { kind: "conversation", plural: "conversations", versioned: false },
  { kind: "external-resource", plural: "external-resources", versioned: false },
  { kind: "project", plural: "projects", versioned: false },
  { kind: "session", plural: "sessions", versioned: false },
];

/** The kind that a resource says. */
export function kindOf(kind: ResourceKind): Kind {
  return KINDS.find(candidate => candidate.kind === kind)!;
}

/** The kind that a path names. */
export function kindOfPlural(plural: KindPlural): Kind {
  return KINDS.find(candidate => candidate.plural === plural)!;
}
