// Generated from the Texera API contract (api/) by openapi-generator. Do not edit.
package org.apache.texera.catalog.model;


import com.fasterxml.jackson.annotation.JsonCreator;
import com.fasterxml.jackson.annotation.JsonValue;

/**
 * How an execution, or an operator in it, stands. An execution that an agent asked for in manual mode is waiting until a person approves it. It is under way while initializing, running or paused, and it has ended once completed, failed or killed, which is what stopping it or declining it does.
 */

public enum ExecutionState {
  
  WAITING("waiting"),
  
  INITIALIZING("initializing"),
  
  RUNNING("running"),
  
  PAUSED("paused"),
  
  COMPLETED("completed"),
  
  FAILED("failed"),
  
  KILLED("killed");

  private String value;

  ExecutionState(String value) {
    this.value = value;
  }

    /**
     * Convert a String into String, as specified in the
     * <a href="https://download.oracle.com/otndocs/jcp/jaxrs-2_0-fr-eval-spec/index.html">See JAX RS 2.0 Specification, section 3.2, p. 12</a>
     */
    public static ExecutionState fromString(String s) {
      for (ExecutionState b : ExecutionState.values()) {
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
  public static ExecutionState fromValue(String value) {
    for (ExecutionState b : ExecutionState.values()) {
      if (b.value.equals(value)) {
        return b;
      }
    }
    throw new IllegalArgumentException("Unexpected value '" + value + "'");
  }
}


