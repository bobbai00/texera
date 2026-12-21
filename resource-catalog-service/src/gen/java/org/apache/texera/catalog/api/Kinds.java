// Generated from the Texera API contract (api/) by api/scripts/generate-tables.ts. Do not edit.
package org.apache.texera.catalog.api;

import org.apache.texera.catalog.model.KindPlural;
import org.apache.texera.catalog.model.ResourceKind;
import java.util.Arrays;
import java.util.Collections;
import java.util.List;

/**
 * The kinds of resource, as the contract says with x-texera-kind.
 */
public final class Kinds {

  /** One kind of resource. */
  public static final class Kind {
    private final ResourceKind kind;
    private final KindPlural plural;
    private final boolean versioned;

    private Kind(ResourceKind kind, KindPlural plural, boolean versioned) {
      this.kind = kind;
      this.plural = plural;
      this.versioned = versioned;
    }

    /** The kind as a resource says it. */
    public ResourceKind kind() {
      return kind;
    }

    /** The kind as a path names it. */
    public KindPlural plural() {
      return plural;
    }

    /** Whether the kind keeps versions. */
    public boolean versioned() {
      return versioned;
    }
  }

  /** Every kind, in the contract's order. */
  public static final List<Kind> ALL =
      Collections.unmodifiableList(
          Arrays.asList(
        new Kind(ResourceKind.fromValue("workflow"), KindPlural.fromValue("workflows"), true),
        new Kind(ResourceKind.fromValue("dataset"), KindPlural.fromValue("datasets"), true),
        new Kind(ResourceKind.fromValue("model"), KindPlural.fromValue("models"), true),
        new Kind(ResourceKind.fromValue("computing-unit"), KindPlural.fromValue("computing-units"), false),
        new Kind(ResourceKind.fromValue("warehouse"), KindPlural.fromValue("warehouses"), false),
        new Kind(ResourceKind.fromValue("environment"), KindPlural.fromValue("environments"), true),
        new Kind(ResourceKind.fromValue("execution"), KindPlural.fromValue("executions"), false),
        new Kind(ResourceKind.fromValue("conversation"), KindPlural.fromValue("conversations"), false),
        new Kind(ResourceKind.fromValue("external-resource"), KindPlural.fromValue("external-resources"), false),
        new Kind(ResourceKind.fromValue("project"), KindPlural.fromValue("projects"), false),
        new Kind(ResourceKind.fromValue("session"), KindPlural.fromValue("sessions"), false)));

  /** The kind that a resource says. */
  public static Kind of(ResourceKind kind) {
    for (Kind candidate : ALL) {
      if (candidate.kind == kind) {
        return candidate;
      }
    }
    throw new IllegalArgumentException("No kind " + kind);
  }

  /** The kind that a path names. */
  public static Kind of(KindPlural plural) {
    for (Kind candidate : ALL) {
      if (candidate.plural == plural) {
        return candidate;
      }
    }
    throw new IllegalArgumentException("No kind " + plural);
  }

  private Kinds() {}
}
