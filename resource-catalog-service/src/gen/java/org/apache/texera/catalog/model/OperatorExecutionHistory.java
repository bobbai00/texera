// Generated from the Texera API contract (api/) by openapi-generator. Do not edit.
package org.apache.texera.catalog.model;

import java.util.ArrayList;
import java.util.Arrays;
import java.util.List;
import org.apache.texera.catalog.model.OperatorExecution;

import java.util.Objects;
import com.fasterxml.jackson.annotation.JsonProperty;
import com.fasterxml.jackson.annotation.JsonCreator;
import com.fasterxml.jackson.annotation.JsonValue;
import com.fasterxml.jackson.annotation.JsonTypeName;

/**
 * The history of what an operation made in an execution, from its own record back to what it began from.
 **/

@JsonTypeName("OperatorExecutionHistory")

public class OperatorExecutionHistory   {
  private List<OperatorExecution> items = new ArrayList<>();

  public OperatorExecutionHistory() {
  }

  @JsonCreator
  public OperatorExecutionHistory(
    @JsonProperty(required = true, value = "items") List<OperatorExecution> items
  ) {
    this.items = items;
  }

  /**
   **/
  public OperatorExecutionHistory items(List<OperatorExecution> items) {
    this.items = items;
    return this;
  }

  
  @JsonProperty(required = true, value = "items")
  public List<OperatorExecution> getItems() {
    return items;
  }

  @JsonProperty(required = true, value = "items")
  public void setItems(List<OperatorExecution> items) {
    this.items = items;
  }

  public OperatorExecutionHistory addItemsItem(OperatorExecution itemsItem) {
    if (this.items == null) {
      this.items = new ArrayList<>();
    }

    this.items.add(itemsItem);
    return this;
  }

  public OperatorExecutionHistory removeItemsItem(OperatorExecution itemsItem) {
    if (itemsItem != null && this.items != null) {
      this.items.remove(itemsItem);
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
    OperatorExecutionHistory operatorExecutionHistory = (OperatorExecutionHistory) o;
    return Objects.equals(this.items, operatorExecutionHistory.items);
  }

  @Override
  public int hashCode() {
    return Objects.hash(items);
  }

  @Override
  public String toString() {
    StringBuilder sb = new StringBuilder();
    sb.append("class OperatorExecutionHistory {\n");
    
    sb.append("    items: ").append(toIndentedString(items)).append("\n");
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
