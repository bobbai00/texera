// Generated from the Texera API contract (api/) by openapi-generator. Do not edit.
package org.apache.texera.catalog.model;

import java.time.OffsetDateTime;
import java.util.ArrayList;
import java.util.Arrays;
import java.util.List;
import org.apache.texera.catalog.model.ExecutionOperator;
import org.apache.texera.catalog.model.ExecutionState;

import java.util.Objects;
import com.fasterxml.jackson.annotation.JsonProperty;
import com.fasterxml.jackson.annotation.JsonCreator;
import com.fasterxml.jackson.annotation.JsonValue;
import com.fasterxml.jackson.annotation.JsonTypeName;

/**
 * An execution of a workflow, as it stands when it is read.
 **/

@JsonTypeName("Execution")

public class Execution   {
  private Integer eid;
  private Integer workflow;
  private ExecutionState state;
  private String error;
  private OffsetDateTime startedAt;
  private OffsetDateTime endedAt;
  private String startedBy;
  private Integer computingUnit;
  private List<ExecutionOperator> operators = new ArrayList<>();

  public Execution() {
  }

  @JsonCreator
  public Execution(
    @JsonProperty(required = true, value = "eid") Integer eid,
    @JsonProperty(required = true, value = "workflow") Integer workflow,
    @JsonProperty(required = true, value = "state") ExecutionState state,
    @JsonProperty(required = true, value = "startedAt") OffsetDateTime startedAt,
    @JsonProperty(required = true, value = "operators") List<ExecutionOperator> operators
  ) {
    this.eid = eid;
    this.workflow = workflow;
    this.state = state;
    this.startedAt = startedAt;
    this.operators = operators;
  }

  /**
   **/
  public Execution eid(Integer eid) {
    this.eid = eid;
    return this;
  }

  
  @JsonProperty(required = true, value = "eid")
  public Integer getEid() {
    return eid;
  }

  @JsonProperty(required = true, value = "eid")
  public void setEid(Integer eid) {
    this.eid = eid;
  }

  /**
   * The workflow it executes.
   **/
  public Execution workflow(Integer workflow) {
    this.workflow = workflow;
    return this;
  }

  
  @JsonProperty(required = true, value = "workflow")
  public Integer getWorkflow() {
    return workflow;
  }

  @JsonProperty(required = true, value = "workflow")
  public void setWorkflow(Integer workflow) {
    this.workflow = workflow;
  }

  /**
   **/
  public Execution state(ExecutionState state) {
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
   * Why it failed or was killed, where there is a reason to give.
   **/
  public Execution error(String error) {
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
   **/
  public Execution startedAt(OffsetDateTime startedAt) {
    this.startedAt = startedAt;
    return this;
  }

  
  @JsonProperty(required = true, value = "startedAt")
  public OffsetDateTime getStartedAt() {
    return startedAt;
  }

  @JsonProperty(required = true, value = "startedAt")
  public void setStartedAt(OffsetDateTime startedAt) {
    this.startedAt = startedAt;
  }

  /**
   * When it ended; absent while it is under way.
   **/
  public Execution endedAt(OffsetDateTime endedAt) {
    this.endedAt = endedAt;
    return this;
  }

  
  @JsonProperty("endedAt")
  public OffsetDateTime getEndedAt() {
    return endedAt;
  }

  @JsonProperty("endedAt")
  public void setEndedAt(OffsetDateTime endedAt) {
    this.endedAt = endedAt;
  }

  /**
   * Who started it, by name.
   **/
  public Execution startedBy(String startedBy) {
    this.startedBy = startedBy;
    return this;
  }

  
  @JsonProperty("startedBy")
  public String getStartedBy() {
    return startedBy;
  }

  @JsonProperty("startedBy")
  public void setStartedBy(String startedBy) {
    this.startedBy = startedBy;
  }

  /**
   * The computing unit it is executed on.
   **/
  public Execution computingUnit(Integer computingUnit) {
    this.computingUnit = computingUnit;
    return this;
  }

  
  @JsonProperty("computingUnit")
  public Integer getComputingUnit() {
    return computingUnit;
  }

  @JsonProperty("computingUnit")
  public void setComputingUnit(Integer computingUnit) {
    this.computingUnit = computingUnit;
  }

  /**
   * What each operator did so far, for the operators that have started. Where the workflow cannot be executed as it is, the operators that are wrong, each with what is wrong with it.
   **/
  public Execution operators(List<ExecutionOperator> operators) {
    this.operators = operators;
    return this;
  }

  
  @JsonProperty(required = true, value = "operators")
  public List<ExecutionOperator> getOperators() {
    return operators;
  }

  @JsonProperty(required = true, value = "operators")
  public void setOperators(List<ExecutionOperator> operators) {
    this.operators = operators;
  }

  public Execution addOperatorsItem(ExecutionOperator operatorsItem) {
    if (this.operators == null) {
      this.operators = new ArrayList<>();
    }

    this.operators.add(operatorsItem);
    return this;
  }

  public Execution removeOperatorsItem(ExecutionOperator operatorsItem) {
    if (operatorsItem != null && this.operators != null) {
      this.operators.remove(operatorsItem);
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
    Execution execution = (Execution) o;
    return Objects.equals(this.eid, execution.eid) &&
        Objects.equals(this.workflow, execution.workflow) &&
        Objects.equals(this.state, execution.state) &&
        Objects.equals(this.error, execution.error) &&
        Objects.equals(this.startedAt, execution.startedAt) &&
        Objects.equals(this.endedAt, execution.endedAt) &&
        Objects.equals(this.startedBy, execution.startedBy) &&
        Objects.equals(this.computingUnit, execution.computingUnit) &&
        Objects.equals(this.operators, execution.operators);
  }

  @Override
  public int hashCode() {
    return Objects.hash(eid, workflow, state, error, startedAt, endedAt, startedBy, computingUnit, operators);
  }

  @Override
  public String toString() {
    StringBuilder sb = new StringBuilder();
    sb.append("class Execution {\n");
    
    sb.append("    eid: ").append(toIndentedString(eid)).append("\n");
    sb.append("    workflow: ").append(toIndentedString(workflow)).append("\n");
    sb.append("    state: ").append(toIndentedString(state)).append("\n");
    sb.append("    error: ").append(toIndentedString(error)).append("\n");
    sb.append("    startedAt: ").append(toIndentedString(startedAt)).append("\n");
    sb.append("    endedAt: ").append(toIndentedString(endedAt)).append("\n");
    sb.append("    startedBy: ").append(toIndentedString(startedBy)).append("\n");
    sb.append("    computingUnit: ").append(toIndentedString(computingUnit)).append("\n");
    sb.append("    operators: ").append(toIndentedString(operators)).append("\n");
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
