// Generated from the Texera API contract (api/) by openapi-generator. Do not edit.
package org.apache.texera.catalog.model;

import java.util.ArrayList;
import java.util.Arrays;
import java.util.List;
import org.apache.texera.catalog.model.ExternalResource;

import java.util.Objects;
import com.fasterxml.jackson.annotation.JsonProperty;
import com.fasterxml.jackson.annotation.JsonCreator;
import com.fasterxml.jackson.annotation.JsonValue;
import com.fasterxml.jackson.annotation.JsonTypeName;

/**
 * One page of a list.
 **/

@JsonTypeName("ExternalResourcePage")

public class ExternalResourcePage   {
  private List<ExternalResource> items = new ArrayList<>();
  private String nextCursor;

  public ExternalResourcePage() {
  }

  @JsonCreator
  public ExternalResourcePage(
    @JsonProperty(required = true, value = "items") List<ExternalResource> items
  ) {
    this.items = items;
  }

  /**
   **/
  public ExternalResourcePage items(List<ExternalResource> items) {
    this.items = items;
    return this;
  }

  
  @JsonProperty(required = true, value = "items")
  public List<ExternalResource> getItems() {
    return items;
  }

  @JsonProperty(required = true, value = "items")
  public void setItems(List<ExternalResource> items) {
    this.items = items;
  }

  public ExternalResourcePage addItemsItem(ExternalResource itemsItem) {
    if (this.items == null) {
      this.items = new ArrayList<>();
    }

    this.items.add(itemsItem);
    return this;
  }

  public ExternalResourcePage removeItemsItem(ExternalResource itemsItem) {
    if (itemsItem != null && this.items != null) {
      this.items.remove(itemsItem);
    }

    return this;
  }
  /**
   * Where the next page starts, to send back as &#x60;cursor&#x60;. Absent on the last page.
   **/
  public ExternalResourcePage nextCursor(String nextCursor) {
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
    ExternalResourcePage externalResourcePage = (ExternalResourcePage) o;
    return Objects.equals(this.items, externalResourcePage.items) &&
        Objects.equals(this.nextCursor, externalResourcePage.nextCursor);
  }

  @Override
  public int hashCode() {
    return Objects.hash(items, nextCursor);
  }

  @Override
  public String toString() {
    StringBuilder sb = new StringBuilder();
    sb.append("class ExternalResourcePage {\n");
    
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
