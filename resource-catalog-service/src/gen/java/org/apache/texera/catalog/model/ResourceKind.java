// Generated from the Texera API contract (api/) by openapi-generator. Do not edit.
package org.apache.texera.catalog.model;


import com.fasterxml.jackson.annotation.JsonCreator;
import com.fasterxml.jackson.annotation.JsonValue;

/**
 * The kinds of resource. A resource says its kind in the singular; a path names it in the plural (KindPlural).
 */

public enum ResourceKind {
  
  WORKFLOW("workflow"),
  
  DATASET("dataset"),
  
  MODEL("model"),
  
  COMPUTING_UNIT("computing-unit"),
  
  WAREHOUSE("warehouse"),
  
  ENVIRONMENT("environment"),
  
  EXECUTION("execution"),
  
  CONVERSATION("conversation"),
  
  EXTERNAL_RESOURCE("external-resource"),
  
  PROJECT("project"),
  
  SESSION("session");

  private String value;

  ResourceKind(String value) {
    this.value = value;
  }

    /**
     * Convert a String into String, as specified in the
     * <a href="https://download.oracle.com/otndocs/jcp/jaxrs-2_0-fr-eval-spec/index.html">See JAX RS 2.0 Specification, section 3.2, p. 12</a>
     */
    public static ResourceKind fromString(String s) {
      for (ResourceKind b : ResourceKind.values()) {
        // using Objects.toString() to be safe if value type non-object type
        // because types like 'int' etc. will be auto-boxed
        if (java.util.Objects.toString(b.value).equals(s)) {
          return b;
        }
      }
      throw new IllegalArgumentException("Unexpected string value '" + s + "'");
    }

  @Override
  @JsonValue
  public String toString() {
    return String.valueOf(value);
  }

  @JsonCreator
  public static ResourceKind fromValue(String value) {
    for (ResourceKind b : ResourceKind.values()) {
      if (b.value.equals(value)) {
        return b;
      }
    }
    throw new IllegalArgumentException("Unexpected value '" + value + "'");
  }
}


