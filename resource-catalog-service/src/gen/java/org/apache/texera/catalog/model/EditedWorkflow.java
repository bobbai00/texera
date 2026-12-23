// Generated from the Texera API contract (api/) by openapi-generator. Do not edit.
package org.apache.texera.catalog.model;

import java.util.ArrayList;
import java.util.Arrays;
import java.util.List;
import org.apache.texera.catalog.model.EditedOperation;
import org.apache.texera.catalog.model.WorkflowResource;

import java.util.Objects;
import com.fasterxml.jackson.annotation.JsonProperty;
import com.fasterxml.jackson.annotation.JsonCreator;
import com.fasterxml.jackson.annotation.JsonValue;
import com.fasterxml.jackson.annotation.JsonTypeName;

/**
 * What a batch did, once it is made and saved.
 **/

@JsonTypeName("EditedWorkflow")

public class EditedWorkflow   {
  private Integer workflow;
  private Integer version;
  private List<EditedOperation> operations;
  private List<WorkflowResource> takenOff;
  private String notCompiled;

  public EditedWorkflow() {
  }

  @JsonCreator
  public EditedWorkflow(
    @JsonProperty(required = true, value = "workflow") Integer workflow,
    @JsonProperty(required = true, value = "operations") List<EditedOperation> operations,
    @JsonProperty(required = true, value = "takenOff") List<WorkflowResource> takenOff
  ) {
    this.workflow = workflow;
    this.operations = operations;
    this.takenOff = takenOff;
  }

  /**
   * The id of a resource. One sequence numbers the resources of every kind, so a rid names one resource whatever its kind.
   **/
  public EditedWorkflow workflow(Integer workflow) {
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
   * The version of the workflow it was saved as.
   **/
  public EditedWorkflow version(Integer version) {
    this.version = version;
    return this;
  }

  
  @JsonProperty("version")
  public Integer getVersion() {
    return version;
  }

  @JsonProperty("version")
  public void setVersion(Integer version) {
    this.version = version;
  }

  /**
   * The operations it wrote, and those that lost what they read as the batch deleted it, each as it now stands.
   **/
  public EditedWorkflow operations(List<EditedOperation> operations) {
    this.operations = operations;
    return this;
  }

  
  @JsonProperty(required = true, value = "operations")
  public List<EditedOperation> getOperations() {
    return operations;
  }

  @JsonProperty(required = true, value = "operations")
  public void setOperations(List<EditedOperation> operations) {
    this.operations = operations;
  }

  public EditedWorkflow addOperationsItem(EditedOperation operationsItem) {
    if (this.operations == null) {
      this.operations = new ArrayList<>();
    }

    this.operations.add(operationsItem);
    return this;
  }

  public EditedWorkflow removeOperationsItem(EditedOperation operationsItem) {
    if (operationsItem != null && this.operations != null) {
      this.operations.remove(operationsItem);
    }

    return this;
  }
  /**
   * The resources taken off the workflow because nothing reads them any more.
   **/
  public EditedWorkflow takenOff(List<WorkflowResource> takenOff) {
    this.takenOff = takenOff;
    return this;
  }

  
  @JsonProperty(required = true, value = "takenOff")
  public List<WorkflowResource> getTakenOff() {
    return takenOff;
  }

  @JsonProperty(required = true, value = "takenOff")
  public void setTakenOff(List<WorkflowResource> takenOff) {
    this.takenOff = takenOff;
  }

  public EditedWorkflow addTakenOffItem(WorkflowResource takenOffItem) {
    if (this.takenOff == null) {
      this.takenOff = new ArrayList<>();
    }

    this.takenOff.add(takenOffItem);
    return this;
  }

  public EditedWorkflow removeTakenOffItem(WorkflowResource takenOffItem) {
    if (takenOffItem != null && this.takenOff != null) {
      this.takenOff.remove(takenOffItem);
    }

    return this;
  }
  /**
   * Why the columns and the problems that only compiling finds are missing, where the workflow could not be compiled.
   **/
  public EditedWorkflow notCompiled(String notCompiled) {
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
    EditedWorkflow editedWorkflow = (EditedWorkflow) o;
    return Objects.equals(this.workflow, editedWorkflow.workflow) &&
        Objects.equals(this.version, editedWorkflow.version) &&
        Objects.equals(this.operations, editedWorkflow.operations) &&
        Objects.equals(this.takenOff, editedWorkflow.takenOff) &&
        Objects.equals(this.notCompiled, editedWorkflow.notCompiled);
  }

  @Override
  public int hashCode() {
    return Objects.hash(workflow, version, operations, takenOff, notCompiled);
  }

  @Override
  public String toString() {
    StringBuilder sb = new StringBuilder();
    sb.append("class EditedWorkflow {\n");
    
    sb.append("    workflow: ").append(toIndentedString(workflow)).append("\n");
    sb.append("    version: ").append(toIndentedString(version)).append("\n");
    sb.append("    operations: ").append(toIndentedString(operations)).append("\n");
    sb.append("    takenOff: ").append(toIndentedString(takenOff)).append("\n");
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
