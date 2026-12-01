// Generated from the Texera API contract (api/) by openapi-generator. Do not edit.
package org.apache.texera.catalog.model;


import java.util.Objects;
import com.fasterxml.jackson.annotation.JsonProperty;
import com.fasterxml.jackson.annotation.JsonCreator;
import com.fasterxml.jackson.annotation.JsonValue;
import com.fasterxml.jackson.annotation.JsonTypeName;

/**
 * An external resource to add, by its address.
 **/

@JsonTypeName("AddExternalResource")

public class AddExternalResource   {
  private String url;

  public AddExternalResource() {
  }

  @JsonCreator
  public AddExternalResource(
    @JsonProperty(required = true, value = "url") String url
  ) {
    this.url = url;
  }

  /**
   * The address of a public repository on GitHub: https://github.com/&lt;owner&gt;/&lt;repository&gt;, or the address of a branch, folder or file in it, which pins the repository at the head of that branch.
   **/
  public AddExternalResource url(String url) {
    this.url = url;
    return this;
  }

  
  @JsonProperty(required = true, value = "url")
  public String getUrl() {
    return url;
  }

  @JsonProperty(required = true, value = "url")
  public void setUrl(String url) {
    this.url = url;
  }


  @Override
  public boolean equals(Object o) {
    if (this == o) {
      return true;
    }
    if (o == null || getClass() != o.getClass()) {
      return false;
    }
    AddExternalResource addExternalResource = (AddExternalResource) o;
    return Objects.equals(this.url, addExternalResource.url);
  }

  @Override
  public int hashCode() {
    return Objects.hash(url);
  }

  @Override
  public String toString() {
    StringBuilder sb = new StringBuilder();
    sb.append("class AddExternalResource {\n");
    
    sb.append("    url: ").append(toIndentedString(url)).append("\n");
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
