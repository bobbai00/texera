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
 * One page of a list.
 **/

@JsonTypeName("OperatorExecutionPage")

public class OperatorExecutionPage   {
  private List<OperatorExecution> items = new ArrayList<>();
  private String nextCursor;

  public OperatorExecutionPage() {
  }

  @JsonCreator
  public OperatorExecutionPage(
    @JsonProperty(required = true, value = "items") List<OperatorExecution> items
  ) {
    this.items = items;
  }

  /**
   **/
  public OperatorExecutionPage items(List<OperatorExecution> items) {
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

  public OperatorExecutionPage addItemsItem(OperatorExecution itemsItem) {
    if (this.items == null) {
      this.items = new ArrayList<>();
    }

    this.items.add(itemsItem);
    return this;
  }

  public OperatorExecutionPage removeItemsItem(OperatorExecution itemsItem) {
    if (itemsItem != null && this.items != null) {
      this.items.remove(itemsItem);
    }

    return this;
  }
  /**
   * Where the next page starts, to send back as &#x60;cursor&#x60;. Absent on the last page.
   **/
  public OperatorExecutionPage nextCursor(String nextCursor) {
    this.nextCursor = nextCursor;
    return this;
  }

  
  @JsonProperty("nextCursor")
  public String getNextCursor() {
    return nextCursor;
  }

  @JsonProperty("nextCursor")
  public void setNextCursor(String nextCursor) {
    this.nextCursor = nextCursor;
  }


  @Override
  public boolean equals(Object o) {
    if (this == o) {
      return true;
    }
    if (o == null || getClass() != o.getClass()) {
      return false;
    }
    OperatorExecutionPage operatorExecutionPage = (OperatorExecutionPage) o;
    return Objects.equals(this.items, operatorExecutionPage.items) &&
        Objects.equals(this.nextCursor, operatorExecutionPage.nextCursor);
  }

  @Override
  public int hashCode() {
    return Objects.hash(items, nextCursor);
  }

  @Override
  public String toString() {
    StringBuilder sb = new StringBuilder();
    sb.append("class OperatorExecutionPage {\n");
    
    sb.append("    items: ").append(toIndentedString(items)).append("\n");
    sb.append("    nextCursor: ").append(toIndentedString(nextCursor)).append("\n");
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
