// Generated from the Texera API contract (api/) by openapi-generator. Do not edit.
package org.apache.texera.catalog.model;

import java.util.ArrayList;
import java.util.Arrays;
import java.util.List;
import org.apache.texera.catalog.model.EnvironmentVersion;

import java.util.Objects;
import com.fasterxml.jackson.annotation.JsonProperty;
import com.fasterxml.jackson.annotation.JsonCreator;
import com.fasterxml.jackson.annotation.JsonValue;
import com.fasterxml.jackson.annotation.JsonTypeName;

/**
 * The versions of an environment, newest first.
 **/

@JsonTypeName("EnvironmentVersionPage")

public class EnvironmentVersionPage   {
  private List<EnvironmentVersion> items = new ArrayList<>();

  public EnvironmentVersionPage() {
  }

  @JsonCreator
  public EnvironmentVersionPage(
    @JsonProperty(required = true, value = "items") List<EnvironmentVersion> items
  ) {
    this.items = items;
  }

  /**
   **/
  public EnvironmentVersionPage items(List<EnvironmentVersion> items) {
    this.items = items;
    return this;
  }

  
  @JsonProperty(required = true, value = "items")
  public List<EnvironmentVersion> getItems() {
    return items;
  }

  @JsonProperty(required = true, value = "items")
  public void setItems(List<EnvironmentVersion> items) {
    this.items = items;
  }

  public EnvironmentVersionPage addItemsItem(EnvironmentVersion itemsItem) {
    if (this.items == null) {
      this.items = new ArrayList<>();
    }

    this.items.add(itemsItem);
    return this;
  }

  public EnvironmentVersionPage removeItemsItem(EnvironmentVersion itemsItem) {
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
    EnvironmentVersionPage environmentVersionPage = (EnvironmentVersionPage) o;
    return Objects.equals(this.items, environmentVersionPage.items);
  }

  @Override
  public int hashCode() {
    return Objects.hash(items);
  }

  @Override
  public String toString() {
    StringBuilder sb = new StringBuilder();
    sb.append("class EnvironmentVersionPage {\n");
    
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
