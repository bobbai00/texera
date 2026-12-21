// Generated from the Texera API contract (api/) by openapi-generator. Do not edit.
package org.apache.texera.common.compiler.workflow;

import org.apache.texera.common.compiler.workflow.ExecutionMode;

import java.util.Objects;
import com.fasterxml.jackson.annotation.JsonProperty;
import com.fasterxml.jackson.annotation.JsonCreator;
import com.fasterxml.jackson.annotation.JsonValue;
import com.fasterxml.jackson.annotation.JsonTypeName;

/**
 * How a workflow is executed.
 **/

@JsonTypeName("WorkflowSettings")

public class WorkflowSettings   {
  private Integer dataTransferBatchSize;
  private ExecutionMode executionMode;

  public WorkflowSettings() {
  }

  @JsonCreator
  public WorkflowSettings(
    @JsonProperty(required = true, value = "dataTransferBatchSize") Integer dataTransferBatchSize
  ) {
    this.dataTransferBatchSize = dataTransferBatchSize;
  }

  /**
   * How many rows go from one operator to the next at once.
   **/
  public WorkflowSettings dataTransferBatchSize(Integer dataTransferBatchSize) {
    this.dataTransferBatchSize = dataTransferBatchSize;
    return this;
  }

  
  @JsonProperty(required = true, value = "dataTransferBatchSize")
  public Integer getDataTransferBatchSize() {
    return dataTransferBatchSize;
  }

  @JsonProperty(required = true, value = "dataTransferBatchSize")
  public void setDataTransferBatchSize(Integer dataTransferBatchSize) {
    this.dataTransferBatchSize = dataTransferBatchSize;
  }

  /**
   * Left out, the site&#39;s default.
   **/
  public WorkflowSettings executionMode(ExecutionMode executionMode) {
    this.executionMode = executionMode;
    return this;
  }

  
  @JsonProperty("executionMode")
  public ExecutionMode getExecutionMode() {
    return executionMode;
  }

  @JsonProperty("executionMode")
  public void setExecutionMode(ExecutionMode executionMode) {
    this.executionMode = executionMode;
  }


  @Override
  public boolean equals(Object o) {
    if (this == o) {
      return true;
    }
    if (o == null || getClass() != o.getClass()) {
      return false;
    }
    WorkflowSettings workflowSettings = (WorkflowSettings) o;
    return Objects.equals(this.dataTransferBatchSize, workflowSettings.dataTransferBatchSize) &&
        Objects.equals(this.executionMode, workflowSettings.executionMode);
  }

  @Override
  public int hashCode() {
    return Objects.hash(dataTransferBatchSize, executionMode);
  }

  @Override
  public String toString() {
    StringBuilder sb = new StringBuilder();
    sb.append("class WorkflowSettings {\n");
    
    sb.append("    dataTransferBatchSize: ").append(toIndentedString(dataTransferBatchSize)).append("\n");
    sb.append("    executionMode: ").append(toIndentedString(executionMode)).append("\n");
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
