// Generated from the Texera API contract (api/) by openapi-generator. Do not edit.
package org.apache.texera.catalog.model;


import java.util.Objects;
import com.fasterxml.jackson.annotation.JsonProperty;
import com.fasterxml.jackson.annotation.JsonCreator;
import com.fasterxml.jackson.annotation.JsonValue;
import com.fasterxml.jackson.annotation.JsonTypeName;

/**
 * What executing a workflow asks for.
 **/

@JsonTypeName("ExecuteWorkflow")

public class ExecuteWorkflow   {
  private Integer computingUnit;
  private Integer waitSeconds;

  public ExecuteWorkflow() {
  }

  @JsonCreator
  public ExecuteWorkflow(
    @JsonProperty(required = true, value = "computingUnit") Integer computingUnit
  ) {
    this.computingUnit = computingUnit;
  }

  /**
   * The rid of the computing unit to execute the workflow on: one that is running and that the caller may use.
   **/
  public ExecuteWorkflow computingUnit(Integer computingUnit) {
    this.computingUnit = computingUnit;
    return this;
  }

  
  @JsonProperty(required = true, value = "computingUnit")
  public Integer getComputingUnit() {
    return computingUnit;
  }

  @JsonProperty(required = true, value = "computingUnit")
  public void setComputingUnit(Integer computingUnit) {
    this.computingUnit = computingUnit;
  }

  /**
   * How many seconds to wait for the execution to end before answering, from 0 to 50. Left out, 30.
   **/
  public ExecuteWorkflow waitSeconds(Integer waitSeconds) {
    this.waitSeconds = waitSeconds;
    return this;
  }

  
  @JsonProperty("waitSeconds")
  public Integer getWaitSeconds() {
    return waitSeconds;
  }

  @JsonProperty("waitSeconds")
  public void setWaitSeconds(Integer waitSeconds) {
    this.waitSeconds = waitSeconds;
  }


  @Override
  public boolean equals(Object o) {
    if (this == o) {
      return true;
    }
    if (o == null || getClass() != o.getClass()) {
      return false;
    }
    ExecuteWorkflow executeWorkflow = (ExecuteWorkflow) o;
    return Objects.equals(this.computingUnit, executeWorkflow.computingUnit) &&
        Objects.equals(this.waitSeconds, executeWorkflow.waitSeconds);
  }

  @Override
  public int hashCode() {
    return Objects.hash(computingUnit, waitSeconds);
  }

  @Override
  public String toString() {
    StringBuilder sb = new StringBuilder();
    sb.append("class ExecuteWorkflow {\n");
    
    sb.append("    computingUnit: ").append(toIndentedString(computingUnit)).append("\n");
    sb.append("    waitSeconds: ").append(toIndentedString(waitSeconds)).append("\n");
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
