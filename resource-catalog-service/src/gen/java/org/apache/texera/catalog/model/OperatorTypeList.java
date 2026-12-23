// Generated from the Texera API contract (api/) by openapi-generator. Do not edit.
package org.apache.texera.catalog.model;

import java.util.ArrayList;
import java.util.Arrays;
import java.util.List;
import org.apache.texera.catalog.model.OperatorType;

import java.util.Objects;
import com.fasterxml.jackson.annotation.JsonProperty;
import com.fasterxml.jackson.annotation.JsonCreator;
import com.fasterxml.jackson.annotation.JsonValue;
import com.fasterxml.jackson.annotation.JsonTypeName;

/**
 * Every operator type, by name.
 **/

@JsonTypeName("OperatorTypeList")

public class OperatorTypeList   {
  private List<OperatorType> items;

  public OperatorTypeList() {
  }

  @JsonCreator
  public OperatorTypeList(
    @JsonProperty(required = true, value = "items") List<OperatorType> items
  ) {
    this.items = items;
  }

  /**
   **/
  public OperatorTypeList items(List<OperatorType> items) {
    this.items = items;
    return this;
  }

  
  @JsonProperty(required = true, value = "items")
  public List<OperatorType> getItems() {
    return items;
  }

  @JsonProperty(required = true, value = "items")
  public void setItems(List<OperatorType> items) {
    this.items = items;
  }

  public OperatorTypeList addItemsItem(OperatorType itemsItem) {
    if (this.items == null) {
      this.items = new ArrayList<>();
    }

    this.items.add(itemsItem);
    return this;
  }

  public OperatorTypeList removeItemsItem(OperatorType itemsItem) {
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
    OperatorTypeList operatorTypeList = (OperatorTypeList) o;
    return Objects.equals(this.items, operatorTypeList.items);
  }

  @Override
  public int hashCode() {
    return Objects.hash(items);
  }

  @Override
  public String toString() {
    StringBuilder sb = new StringBuilder();
    sb.append("class OperatorTypeList {\n");
    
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
