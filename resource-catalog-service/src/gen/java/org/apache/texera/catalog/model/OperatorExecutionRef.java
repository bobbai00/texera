// Generated from the Texera API contract (api/) by openapi-generator. Do not edit.
package org.apache.texera.catalog.model;


import java.util.Objects;
import com.fasterxml.jackson.annotation.JsonProperty;
import com.fasterxml.jackson.annotation.JsonCreator;
import com.fasterxml.jackson.annotation.JsonValue;
import com.fasterxml.jackson.annotation.JsonTypeName;

/**
 * An operation of a workflow in one execution.
 **/

@JsonTypeName("OperatorExecutionRef")

public class OperatorExecutionRef   {
  private Integer workflow;
  private Integer eid;
  private String operatorId;

  public OperatorExecutionRef() {
  }

  @JsonCreator
  public OperatorExecutionRef(
    @JsonProperty(required = true, value = "workflow") Integer workflow,
    @JsonProperty(required = true, value = "eid") Integer eid,
    @JsonProperty(required = true, value = "operatorId") String operatorId
  ) {
    this.workflow = workflow;
    this.eid = eid;
    this.operatorId = operatorId;
  }

  /**
   * The workflow.
   **/
  public OperatorExecutionRef workflow(Integer workflow) {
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
  public OperatorExecutionRef eid(Integer eid) {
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
   * The operation&#39;s id in the workflow.
   **/
  public OperatorExecutionRef operatorId(String operatorId) {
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


  @Override
  public boolean equals(Object o) {
    if (this == o) {
      return true;
    }
    if (o == null || getClass() != o.getClass()) {
      return false;
    }
    OperatorExecutionRef operatorExecutionRef = (OperatorExecutionRef) o;
    return Objects.equals(this.workflow, operatorExecutionRef.workflow) &&
        Objects.equals(this.eid, operatorExecutionRef.eid) &&
        Objects.equals(this.operatorId, operatorExecutionRef.operatorId);
  }

  @Override
  public int hashCode() {
    return Objects.hash(workflow, eid, operatorId);
  }

  @Override
  public String toString() {
    StringBuilder sb = new StringBuilder();
    sb.append("class OperatorExecutionRef {\n");
    
    sb.append("    workflow: ").append(toIndentedString(workflow)).append("\n");
    sb.append("    eid: ").append(toIndentedString(eid)).append("\n");
    sb.append("    operatorId: ").append(toIndentedString(operatorId)).append("\n");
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
