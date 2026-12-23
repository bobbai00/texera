// Generated from the Texera API contract (api/) by openapi-generator. Do not edit.
package org.apache.texera.catalog.model;

import java.util.ArrayList;
import java.util.Arrays;
import java.util.List;
import org.apache.texera.catalog.model.WrittenOperation;

import java.util.Objects;
import com.fasterxml.jackson.annotation.JsonProperty;
import com.fasterxml.jackson.annotation.JsonCreator;
import com.fasterxml.jackson.annotation.JsonValue;
import com.fasterxml.jackson.annotation.JsonTypeName;

/**
 * A change to a workflow, as one batch.
 **/

@JsonTypeName("WorkflowEdit")

public class WorkflowEdit   {
  private List<WrittenOperation> operations;
  private List<String> delete;

  public WorkflowEdit() {
  }

  /**
   * The operations to write: new ones, and changes to ones the workflow has.
   **/
  public WorkflowEdit operations(List<WrittenOperation> operations) {
    this.operations = operations;
    return this;
  }

  
  @JsonProperty("operations")
  public List<WrittenOperation> getOperations() {
    return operations;
  }

  @JsonProperty("operations")
  public void setOperations(List<WrittenOperation> operations) {
    this.operations = operations;
  }

  public WorkflowEdit addOperationsItem(WrittenOperation operationsItem) {
    if (this.operations == null) {
      this.operations = new ArrayList<>();
    }

    this.operations.add(operationsItem);
    return this;
  }

  public WorkflowEdit removeOperationsItem(WrittenOperation operationsItem) {
    if (operationsItem != null && this.operations != null) {
      this.operations.remove(operationsItem);
    }

    return this;
  }
  /**
   * What to delete, by its id: operations, with their results and the reads of them, and resources, with the reads of them.
   **/
  public WorkflowEdit delete(List<String> delete) {
    this.delete = delete;
    return this;
  }

  
  @JsonProperty("delete")
  public List<String> getDelete() {
    return delete;
  }

  @JsonProperty("delete")
  public void setDelete(List<String> delete) {
    this.delete = delete;
  }

  public WorkflowEdit addDeleteItem(String deleteItem) {
    if (this.delete == null) {
      this.delete = new ArrayList<>();
    }

    this.delete.add(deleteItem);
    return this;
  }

  public WorkflowEdit removeDeleteItem(String deleteItem) {
    if (deleteItem != null && this.delete != null) {
      this.delete.remove(deleteItem);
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
    WorkflowEdit workflowEdit = (WorkflowEdit) o;
    return Objects.equals(this.operations, workflowEdit.operations) &&
        Objects.equals(this.delete, workflowEdit.delete);
  }

  @Override
  public int hashCode() {
    return Objects.hash(operations, delete);
  }

  @Override
  public String toString() {
    StringBuilder sb = new StringBuilder();
    sb.append("class WorkflowEdit {\n");
    
    sb.append("    operations: ").append(toIndentedString(operations)).append("\n");
    sb.append("    delete: ").append(toIndentedString(delete)).append("\n");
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
