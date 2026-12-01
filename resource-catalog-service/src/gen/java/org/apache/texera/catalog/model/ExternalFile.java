// Generated from the Texera API contract (api/) by openapi-generator. Do not edit.
package org.apache.texera.catalog.model;


import java.util.Objects;
import com.fasterxml.jackson.annotation.JsonProperty;
import com.fasterxml.jackson.annotation.JsonCreator;
import com.fasterxml.jackson.annotation.JsonValue;
import com.fasterxml.jackson.annotation.JsonTypeName;

/**
 * A file of an external resource at its revision.
 **/

@JsonTypeName("ExternalFile")

public class ExternalFile   {
  private String path;
  private Long size;

  public ExternalFile() {
  }

  @JsonCreator
  public ExternalFile(
    @JsonProperty(required = true, value = "path") String path,
    @JsonProperty(required = true, value = "size") Long size
  ) {
    this.path = path;
    this.size = size;
  }

  /**
   * The file&#39;s path from the resource&#39;s root, such as &#x60;src/analysis.py&#x60;.
   **/
  public ExternalFile path(String path) {
    this.path = path;
    return this;
  }

  
  @JsonProperty(required = true, value = "path")
  public String getPath() {
    return path;
  }

  @JsonProperty(required = true, value = "path")
  public void setPath(String path) {
    this.path = path;
  }

  /**
   * Its size, in bytes.
   **/
  public ExternalFile size(Long size) {
    this.size = size;
    return this;
  }

  
  @JsonProperty(required = true, value = "size")
  public Long getSize() {
    return size;
  }

  @JsonProperty(required = true, value = "size")
  public void setSize(Long size) {
    this.size = size;
  }


  @Override
  public boolean equals(Object o) {
    if (this == o) {
      return true;
    }
    if (o == null || getClass() != o.getClass()) {
      return false;
    }
    ExternalFile externalFile = (ExternalFile) o;
    return Objects.equals(this.path, externalFile.path) &&
        Objects.equals(this.size, externalFile.size);
  }

  @Override
  public int hashCode() {
    return Objects.hash(path, size);
  }

  @Override
  public String toString() {
    StringBuilder sb = new StringBuilder();
    sb.append("class ExternalFile {\n");
    
    sb.append("    path: ").append(toIndentedString(path)).append("\n");
    sb.append("    size: ").append(toIndentedString(size)).append("\n");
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
