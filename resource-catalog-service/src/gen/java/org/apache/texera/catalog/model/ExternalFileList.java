// Generated from the Texera API contract (api/) by openapi-generator. Do not edit.
package org.apache.texera.catalog.model;

import java.util.ArrayList;
import java.util.Arrays;
import java.util.List;
import org.apache.texera.catalog.model.ExternalFile;

import java.util.Objects;
import com.fasterxml.jackson.annotation.JsonProperty;
import com.fasterxml.jackson.annotation.JsonCreator;
import com.fasterxml.jackson.annotation.JsonValue;
import com.fasterxml.jackson.annotation.JsonTypeName;

/**
 * The files of an external resource at its revision, in the order of their paths.
 **/

@JsonTypeName("ExternalFileList")

public class ExternalFileList   {
  private List<ExternalFile> items = new ArrayList<>();
  private Boolean truncated;

  public ExternalFileList() {
  }

  @JsonCreator
  public ExternalFileList(
    @JsonProperty(required = true, value = "items") List<ExternalFile> items,
    @JsonProperty(required = true, value = "truncated") Boolean truncated
  ) {
    this.items = items;
    this.truncated = truncated;
  }

  /**
   **/
  public ExternalFileList items(List<ExternalFile> items) {
    this.items = items;
    return this;
  }

  
  @JsonProperty(required = true, value = "items")
  public List<ExternalFile> getItems() {
    return items;
  }

  @JsonProperty(required = true, value = "items")
  public void setItems(List<ExternalFile> items) {
    this.items = items;
  }

  public ExternalFileList addItemsItem(ExternalFile itemsItem) {
    if (this.items == null) {
      this.items = new ArrayList<>();
    }

    this.items.add(itemsItem);
    return this;
  }

  public ExternalFileList removeItemsItem(ExternalFile itemsItem) {
    if (itemsItem != null && this.items != null) {
      this.items.remove(itemsItem);
    }

    return this;
  }
  /**
   * Whether the provider gave fewer files than the resource holds, as for a very large repository.
   **/
  public ExternalFileList truncated(Boolean truncated) {
    this.truncated = truncated;
    return this;
  }

  
  @JsonProperty(required = true, value = "truncated")
  public Boolean getTruncated() {
    return truncated;
  }

  @JsonProperty(required = true, value = "truncated")
  public void setTruncated(Boolean truncated) {
    this.truncated = truncated;
  }


  @Override
  public boolean equals(Object o) {
    if (this == o) {
      return true;
    }
    if (o == null || getClass() != o.getClass()) {
      return false;
    }
    ExternalFileList externalFileList = (ExternalFileList) o;
    return Objects.equals(this.items, externalFileList.items) &&
        Objects.equals(this.truncated, externalFileList.truncated);
  }

  @Override
  public int hashCode() {
    return Objects.hash(items, truncated);
  }

  @Override
  public String toString() {
    StringBuilder sb = new StringBuilder();
    sb.append("class ExternalFileList {\n");
    
    sb.append("    items: ").append(toIndentedString(items)).append("\n");
    sb.append("    truncated: ").append(toIndentedString(truncated)).append("\n");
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
