// Generated from the Texera API contract (api/) by openapi-generator. Do not edit.
package org.apache.texera.catalog.model;


import java.util.Objects;
import com.fasterxml.jackson.annotation.JsonProperty;
import com.fasterxml.jackson.annotation.JsonCreator;
import com.fasterxml.jackson.annotation.JsonValue;
import com.fasterxml.jackson.annotation.JsonTypeName;

/**
 * One file of an external resource at its revision.
 **/

@JsonTypeName("ExternalFileContent")

public class ExternalFileContent   {
  private String path;
  private String revision;
  private Long size;
  private String text;
  private String withheld;

  public ExternalFileContent() {
  }

  @JsonCreator
  public ExternalFileContent(
    @JsonProperty(required = true, value = "path") String path,
    @JsonProperty(required = true, value = "revision") String revision,
    @JsonProperty(required = true, value = "size") Long size
  ) {
    this.path = path;
    this.revision = revision;
    this.size = size;
  }

  /**
   **/
  public ExternalFileContent path(String path) {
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
   * The revision it was read at: the resource&#39;s.
   **/
  public ExternalFileContent revision(String revision) {
    this.revision = revision;
    return this;
  }

  
  @JsonProperty(required = true, value = "revision")
  public String getRevision() {
    return revision;
  }

  @JsonProperty(required = true, value = "revision")
  public void setRevision(String revision) {
    this.revision = revision;
  }

  /**
   * Its size, in bytes.
   **/
  public ExternalFileContent size(Long size) {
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

  /**
   * Its text: absent when it is not text, or longer than can be read at once.
   **/
  public ExternalFileContent text(String text) {
    this.text = text;
    return this;
  }

  
  @JsonProperty("text")
  public String getText() {
    return text;
  }

  @JsonProperty("text")
  public void setText(String text) {
    this.text = text;
  }

  /**
   * Why there is no text, when there is none.
   **/
  public ExternalFileContent withheld(String withheld) {
    this.withheld = withheld;
    return this;
  }

  
  @JsonProperty("withheld")
  public String getWithheld() {
    return withheld;
  }

  @JsonProperty("withheld")
  public void setWithheld(String withheld) {
    this.withheld = withheld;
  }


  @Override
  public boolean equals(Object o) {
    if (this == o) {
      return true;
    }
    if (o == null || getClass() != o.getClass()) {
      return false;
    }
    ExternalFileContent externalFileContent = (ExternalFileContent) o;
    return Objects.equals(this.path, externalFileContent.path) &&
        Objects.equals(this.revision, externalFileContent.revision) &&
        Objects.equals(this.size, externalFileContent.size) &&
        Objects.equals(this.text, externalFileContent.text) &&
        Objects.equals(this.withheld, externalFileContent.withheld);
  }

  @Override
  public int hashCode() {
    return Objects.hash(path, revision, size, text, withheld);
  }

  @Override
  public String toString() {
    StringBuilder sb = new StringBuilder();
    sb.append("class ExternalFileContent {\n");
    
    sb.append("    path: ").append(toIndentedString(path)).append("\n");
    sb.append("    revision: ").append(toIndentedString(revision)).append("\n");
    sb.append("    size: ").append(toIndentedString(size)).append("\n");
    sb.append("    text: ").append(toIndentedString(text)).append("\n");
    sb.append("    withheld: ").append(toIndentedString(withheld)).append("\n");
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
