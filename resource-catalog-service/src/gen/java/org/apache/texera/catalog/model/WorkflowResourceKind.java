// Generated from the Texera API contract (api/) by openapi-generator. Do not edit.
package org.apache.texera.catalog.model;


import com.fasterxml.jackson.annotation.JsonCreator;
import com.fasterxml.jackson.annotation.JsonValue;

/**
 * What a resource on a workflow is: a version of a dataset or a model, a version of a result that a workflow keeps, or an external resource at one commit.
 */

public enum WorkflowResourceKind {
  
  VERSION("version"),
  
  RESULT_VERSION("result-version"),
  
  EXTERNAL_RESOURCE("external-resource");

  private String value;

  WorkflowResourceKind(String value) {
    this.value = value;
  }

    /**
     * Convert a String into String, as specified in the
     * <a href="https://download.oracle.com/otndocs/jcp/jaxrs-2_0-fr-eval-spec/index.html">See JAX RS 2.0 Specification, section 3.2, p. 12</a>
     */
    public static WorkflowResourceKind fromString(String s) {
      for (WorkflowResourceKind b : WorkflowResourceKind.values()) {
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
  public static WorkflowResourceKind fromValue(String value) {
    for (WorkflowResourceKind b : WorkflowResourceKind.values()) {
      if (b.value.equals(value)) {
        return b;
      }
    }
    throw new IllegalArgumentException("Unexpected value '" + value + "'");
  }
}


