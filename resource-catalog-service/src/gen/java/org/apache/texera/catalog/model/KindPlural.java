// Generated from the Texera API contract (api/) by openapi-generator. Do not edit.
package org.apache.texera.catalog.model;


import com.fasterxml.jackson.annotation.JsonCreator;
import com.fasterxml.jackson.annotation.JsonValue;

/**
 * A kind as a path names it: its plural.
 */

public enum KindPlural {
  
  WORKFLOWS("workflows"),
  
  DATASETS("datasets"),
  
  MODELS("models"),
  
  COMPUTING_UNITS("computing-units"),
  
  WAREHOUSES("warehouses"),
  
  ENVIRONMENTS("environments"),
  
  EXECUTIONS("executions"),
  
  CONVERSATIONS("conversations"),
  
  EXTERNAL_RESOURCES("external-resources"),
  
  PROJECTS("projects"),
  
  SESSIONS("sessions");

  private String value;

  KindPlural(String value) {
    this.value = value;
  }

    /**
     * Convert a String into String, as specified in the
     * <a href="https://download.oracle.com/otndocs/jcp/jaxrs-2_0-fr-eval-spec/index.html">See JAX RS 2.0 Specification, section 3.2, p. 12</a>
     */
    public static KindPlural fromString(String s) {
      for (KindPlural b : KindPlural.values()) {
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
  public static KindPlural fromValue(String value) {
    for (KindPlural b : KindPlural.values()) {
      if (b.value.equals(value)) {
        return b;
      }
    }
    throw new IllegalArgumentException("Unexpected value '" + value + "'");
  }
}


