// Generated from the Texera API contract (api/) by openapi-generator. Do not edit.
package org.apache.texera.catalog.model;

import java.util.ArrayList;
import java.util.Arrays;
import java.util.List;
import org.apache.texera.catalog.model.ExecutionState;

import java.util.Objects;
import com.fasterxml.jackson.annotation.JsonProperty;
import com.fasterxml.jackson.annotation.JsonCreator;
import com.fasterxml.jackson.annotation.JsonValue;
import com.fasterxml.jackson.annotation.JsonTypeName;

/**
 * What one operator did in an execution, as it was last recorded.
 **/

@JsonTypeName("ExecutionOperator")

public class ExecutionOperator   {
  private String operatorId;
  private String name;
  private ExecutionState state;
  private Long inputRows;
  private Long outputRows;
  private String error;
  private List<String> warnings;

  public ExecutionOperator() {
  }

  @JsonCreator
  public ExecutionOperator(
    @JsonProperty(required = true, value = "operatorId") String operatorId,
    @JsonProperty(required = true, value = "name") String name,
    @JsonProperty(required = true, value = "state") ExecutionState state,
    @JsonProperty(required = true, value = "inputRows") Long inputRows,
    @JsonProperty(required = true, value = "outputRows") Long outputRows
  ) {
    this.operatorId = operatorId;
    this.name = name;
    this.state = state;
    this.inputRows = inputRows;
    this.outputRows = outputRows;
  }

  /**
   * The operator&#39;s id in the workflow.
   **/
  public ExecutionOperator operatorId(String operatorId) {
    this.operatorId = operatorId;
    return this;
  }

  
  @JsonProperty(required = true, value = "operatorId")
  public String getOperatorId() {
    return operatorId;
  }

  @JsonProperty(required = true, value = "operatorId")
  public void setOperatorId(String operatorId) {
    this.operatorId = operatorId;
  }

  /**
   * The operator&#39;s name on the canvas.
   **/
  public ExecutionOperator name(String name) {
    this.name = name;
    return this;
  }

  
  @JsonProperty(required = true, value = "name")
  public String getName() {
    return name;
  }

  @JsonProperty(required = true, value = "name")
  public void setName(String name) {
    this.name = name;
  }

  /**
   **/
  public ExecutionOperator state(ExecutionState state) {
    this.state = state;
    return this;
  }

  
  @JsonProperty(required = true, value = "state")
  public ExecutionState getState() {
    return state;
  }

  @JsonProperty(required = true, value = "state")
  public void setState(ExecutionState state) {
    this.state = state;
  }

  /**
   * How many rows it has taken in. None where its result was taken from an earlier execution, which kept it, and not computed again.
   **/
  public ExecutionOperator inputRows(Long inputRows) {
    this.inputRows = inputRows;
    return this;
  }

  
  @JsonProperty(required = true, value = "inputRows")
  public Long getInputRows() {
    return inputRows;
  }

  @JsonProperty(required = true, value = "inputRows")
  public void setInputRows(Long inputRows) {
    this.inputRows = inputRows;
  }

  /**
   * How many rows it has put out. None where it was not computed, because the result of an operator after it was taken from an earlier execution.
   **/
  public ExecutionOperator outputRows(Long outputRows) {
    this.outputRows = outputRows;
    return this;
  }

  
  @JsonProperty(required = true, value = "outputRows")
  public Long getOutputRows() {
    return outputRows;
  }

  @JsonProperty(required = true, value = "outputRows")
  public void setOutputRows(Long outputRows) {
    this.outputRows = outputRows;
  }

  /**
   * What it failed with, of Python code the whole traceback; or, where the workflow cannot be executed as it is because of the operator, what is wrong with it.
   **/
  public ExecutionOperator error(String error) {
    this.error = error;
    return this;
  }

  
  @JsonProperty("error")
  public String getError() {
    return error;
  }

  @JsonProperty("error")
  public void setError(String error) {
    this.error = error;
  }

  /**
   * What it warned of while it was executed, such as rows of a file it could not read.
   **/
  public ExecutionOperator warnings(List<String> warnings) {
    this.warnings = warnings;
    return this;
  }

  
  @JsonProperty("warnings")
  public List<String> getWarnings() {
    return warnings;
  }

  @JsonProperty("warnings")
  public void setWarnings(List<String> warnings) {
    this.warnings = warnings;
  }

  public ExecutionOperator addWarningsItem(String warningsItem) {
    if (this.warnings == null) {
      this.warnings = new ArrayList<>();
    }

    this.warnings.add(warningsItem);
    return this;
  }

  public ExecutionOperator removeWarningsItem(String warningsItem) {
    if (warningsItem != null && this.warnings != null) {
      this.warnings.remove(warningsItem);
    }

    return this;
  }

  @Override
  public boolean equals(Object o) {
    if (this == o) {
      return true;
    }
    if (o == null || getClass() != o.getClass()) {
      return false;
    }
    ExecutionOperator executionOperator = (ExecutionOperator) o;
    return Objects.equals(this.operatorId, executionOperator.operatorId) &&
        Objects.equals(this.name, executionOperator.name) &&
        Objects.equals(this.state, executionOperator.state) &&
        Objects.equals(this.inputRows, executionOperator.inputRows) &&
        Objects.equals(this.outputRows, executionOperator.outputRows) &&
        Objects.equals(this.error, executionOperator.error) &&
        Objects.equals(this.warnings, executionOperator.warnings);
  }

  @Override
  public int hashCode() {
    return Objects.hash(operatorId, name, state, inputRows, outputRows, error, warnings);
  }

  @Override
  public String toString() {
    StringBuilder sb = new StringBuilder();
    sb.append("class ExecutionOperator {\n");
    
    sb.append("    operatorId: ").append(toIndentedString(operatorId)).append("\n");
    sb.append("    name: ").append(toIndentedString(name)).append("\n");
    sb.append("    state: ").append(toIndentedString(state)).append("\n");
    sb.append("    inputRows: ").append(toIndentedString(inputRows)).append("\n");
    sb.append("    outputRows: ").append(toIndentedString(outputRows)).append("\n");
    sb.append("    error: ").append(toIndentedString(error)).append("\n");
    sb.append("    warnings: ").append(toIndentedString(warnings)).append("\n");
    sb.append("}");
    return sb.toString();
  }

  /**
   * Convert the given object to string with each line indented by 4 spaces
   * (except the first line).
   */
  private String toIndentedString(Object o) {
    return o == null ? "null" : o.toString().replace("\n", "\n    ");
  }


}
