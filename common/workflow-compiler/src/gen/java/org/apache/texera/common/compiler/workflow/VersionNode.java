// Generated from the Texera API contract (api/) by openapi-generator. Do not edit.
package org.apache.texera.common.compiler.workflow;

import org.apache.texera.common.compiler.workflow.Point;

import java.util.Objects;
import com.fasterxml.jackson.annotation.JsonProperty;
import com.fasterxml.jackson.annotation.JsonCreator;
import com.fasterxml.jackson.annotation.JsonValue;
import com.fasterxml.jackson.annotation.JsonTypeName;

/**
 * A version of a dataset or of a model on a workflow.
 **/

@JsonTypeName("VersionNode")

public class VersionNode   {
  private String id;
  private String path;
  private Point position;

  public VersionNode() {
  }

  @JsonCreator
  public VersionNode(
    @JsonProperty(required = true, value = "id") String id,
    @JsonProperty(required = true, value = "path") String path,
    @JsonProperty(required = true, value = "position") Point position
  ) {
    this.id = id;
    this.path = path;
    this.position = position;
  }

  /**
   * Its id on the workflow.
   **/
  public VersionNode id(String id) {
    this.id = id;
    return this;
  }

  
  @JsonProperty(required = true, value = "id")
  public String getId() {
    return id;
  }

  @JsonProperty(required = true, value = "id")
  public void setId(String id) {
    this.id = id;
  }

  /**
   * The version, by the path operators name it with: /dataset/&lt;owner&#39;s email&gt;/&lt;dataset&#39;s name&gt;/&lt;version&#39;s name&gt;, or /model/... for a model&#39;s. A read of it names the file it reads.
   **/
  public VersionNode path(String path) {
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
   **/
  public VersionNode position(Point position) {
    this.position = position;
    return this;
  }

  
  @JsonProperty(required = true, value = "position")
  public Point getPosition() {
    return position;
  }

  @JsonProperty(required = true, value = "position")
  public void setPosition(Point position) {
    this.position = position;
  }


  @Override
  public boolean equals(Object o) {
    if (this == o) {
      return true;
    }
    if (o == null || getClass() != o.getClass()) {
      return false;
    }
    VersionNode versionNode = (VersionNode) o;
    return Objects.equals(this.id, versionNode.id) &&
        Objects.equals(this.path, versionNode.path) &&
        Objects.equals(this.position, versionNode.position);
  }

  @Override
  public int hashCode() {
    return Objects.hash(id, path, position);
  }

  @Override
  public String toString() {
    StringBuilder sb = new StringBuilder();
    sb.append("class VersionNode {\n");
    
    sb.append("    id: ").append(toIndentedString(id)).append("\n");
    sb.append("    path: ").append(toIndentedString(path)).append("\n");
    sb.append("    position: ").append(toIndentedString(position)).append("\n");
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
