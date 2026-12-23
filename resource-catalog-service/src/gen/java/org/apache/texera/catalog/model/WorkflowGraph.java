// Generated from the Texera API contract (api/) by openapi-generator. Do not edit.
package org.apache.texera.catalog.model;

import java.util.ArrayList;
import java.util.Arrays;
import java.util.List;
import org.apache.texera.catalog.model.WorkflowOperation;
import org.apache.texera.catalog.model.WorkflowResource;

import java.util.Objects;
import com.fasterxml.jackson.annotation.JsonProperty;
import com.fasterxml.jackson.annotation.JsonCreator;
import com.fasterxml.jackson.annotation.JsonValue;
import com.fasterxml.jackson.annotation.JsonTypeName;

/**
 * A workflow as it is being edited: the resources on it, and its operations, each after those it reads from.
 **/

@JsonTypeName("WorkflowGraph")

public class WorkflowGraph   {
  private Integer workflow;
  private List<WorkflowResource> resources;
  private List<WorkflowOperation> operations;
  private String notCompiled;

  public WorkflowGraph() {
  }

  @JsonCreator
  public WorkflowGraph(
    @JsonProperty(required = true, value = "workflow") Integer workflow,
    @JsonProperty(required = true, value = "resources") List<WorkflowResource> resources,
    @JsonProperty(required = true, value = "operations") List<WorkflowOperation> operations
  ) {
    this.workflow = workflow;
    this.resources = resources;
    this.operations = operations;
  }

  /**
   * The id of a resource. One sequence numbers the resources of every kind, so a rid names one resource whatever its kind.
   **/
  public WorkflowGraph workflow(Integer workflow) {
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
  public WorkflowGraph resources(List<WorkflowResource> resources) {
    this.resources = resources;
    return this;
  }

  
  @JsonProperty(required = true, value = "resources")
  public List<WorkflowResource> getResources() {
    return resources;
  }

  @JsonProperty(required = true, value = "resources")
  public void setResources(List<WorkflowResource> resources) {
    this.resources = resources;
  }

  public WorkflowGraph addResourcesItem(WorkflowResource resourcesItem) {
    if (this.resources == null) {
      this.resources = new ArrayList<>();
    }

    this.resources.add(resourcesItem);
    return this;
  }

  public WorkflowGraph removeResourcesItem(WorkflowResource resourcesItem) {
    if (resourcesItem != null && this.resources != null) {
      this.resources.remove(resourcesItem);
    }

    return this;
  }
  /**
   **/
  public WorkflowGraph operations(List<WorkflowOperation> operations) {
    this.operations = operations;
    return this;
  }

  
  @JsonProperty(required = true, value = "operations")
  public List<WorkflowOperation> getOperations() {
    return operations;
  }

  @JsonProperty(required = true, value = "operations")
  public void setOperations(List<WorkflowOperation> operations) {
    this.operations = operations;
  }

  public WorkflowGraph addOperationsItem(WorkflowOperation operationsItem) {
    if (this.operations == null) {
      this.operations = new ArrayList<>();
    }

    this.operations.add(operationsItem);
    return this;
  }

  public WorkflowGraph removeOperationsItem(WorkflowOperation operationsItem) {
    if (operationsItem != null && this.operations != null) {
      this.operations.remove(operationsItem);
    }

    return this;
  }
  /**
   * Why the columns and the problems that only compiling finds are missing, where the workflow could not be compiled.
   **/
  public WorkflowGraph notCompiled(String notCompiled) {
    this.notCompiled = notCompiled;
    return this;
  }

  
  @JsonProperty("notCompiled")
  public String getNotCompiled() {
    return notCompiled;
  }

  @JsonProperty("notCompiled")
  public void setNotCompiled(String notCompiled) {
    this.notCompiled = notCompiled;
  }


  @Override
  public boolean equals(Object o) {
    if (this == o) {
      return true;
    }
    if (o == null || getClass() != o.getClass()) {
      return false;
    }
    WorkflowGraph workflowGraph = (WorkflowGraph) o;
    return Objects.equals(this.workflow, workflowGraph.workflow) &&
        Objects.equals(this.resources, workflowGraph.resources) &&
        Objects.equals(this.operations, workflowGraph.operations) &&
        Objects.equals(this.notCompiled, workflowGraph.notCompiled);
  }

  @Override
  public int hashCode() {
    return Objects.hash(workflow, resources, operations, notCompiled);
  }

  @Override
  public String toString() {
    StringBuilder sb = new StringBuilder();
    sb.append("class WorkflowGraph {\n");
    
    sb.append("    workflow: ").append(toIndentedString(workflow)).append("\n");
    sb.append("    resources: ").append(toIndentedString(resources)).append("\n");
    sb.append("    operations: ").append(toIndentedString(operations)).append("\n");
    sb.append("    notCompiled: ").append(toIndentedString(notCompiled)).append("\n");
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
