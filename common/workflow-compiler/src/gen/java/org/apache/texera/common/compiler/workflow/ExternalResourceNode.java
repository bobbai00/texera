// Generated from the Texera API contract (api/) by openapi-generator. Do not edit.
package org.apache.texera.common.compiler.workflow;

import org.apache.texera.common.compiler.workflow.Point;

import java.util.Objects;
import com.fasterxml.jackson.annotation.JsonProperty;
import com.fasterxml.jackson.annotation.JsonCreator;
import com.fasterxml.jackson.annotation.JsonValue;
import com.fasterxml.jackson.annotation.JsonTypeName;

/**
 * An external resource on a workflow, at one revision: a repository whose code operations were made from.
 **/

@JsonTypeName("ExternalResourceNode")

public class ExternalResourceNode   {
  private String id;
  private Integer rid;
  private String name;
  private String revision;
  private Point position;

  public ExternalResourceNode() {
  }

  @JsonCreator
  public ExternalResourceNode(
    @JsonProperty(required = true, value = "id") String id,
    @JsonProperty(required = true, value = "rid") Integer rid,
    @JsonProperty(required = true, value = "name") String name,
    @JsonProperty(required = true, value = "revision") String revision,
    @JsonProperty(required = true, value = "position") Point position
  ) {
    this.id = id;
    this.rid = rid;
    this.name = name;
    this.revision = revision;
    this.position = position;
  }

  /**
   * Its id on the workflow.
   **/
  public ExternalResourceNode id(String id) {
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
   * The external resource.
   **/
  public ExternalResourceNode rid(Integer rid) {
    this.rid = rid;
    return this;
  }

  
  @JsonProperty(required = true, value = "rid")
  public Integer getRid() {
    return rid;
  }

  @JsonProperty(required = true, value = "rid")
  public void setRid(Integer rid) {
    this.rid = rid;
  }

  /**
   * Its name when it was put on the workflow.
   **/
  public ExternalResourceNode name(String name) {
    this.name = name;
    return this;
  }

  
  @JsonProperty(required = true, value = "name")
  public String getName() {
    return name;
  }

  @JsonProperty(required = true, value = "name")
  public void setName(String name) {
    this.name = name;
  }

  /**
   * The commit it is read at.
   **/
  public ExternalResourceNode revision(String revision) {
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
   **/
  public ExternalResourceNode position(Point position) {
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
    ExternalResourceNode externalResourceNode = (ExternalResourceNode) o;
    return Objects.equals(this.id, externalResourceNode.id) &&
        Objects.equals(this.rid, externalResourceNode.rid) &&
        Objects.equals(this.name, externalResourceNode.name) &&
        Objects.equals(this.revision, externalResourceNode.revision) &&
        Objects.equals(this.position, externalResourceNode.position);
  }

  @Override
  public int hashCode() {
    return Objects.hash(id, rid, name, revision, position);
  }

  @Override
  public String toString() {
    StringBuilder sb = new StringBuilder();
    sb.append("class ExternalResourceNode {\n");
    
    sb.append("    id: ").append(toIndentedString(id)).append("\n");
    sb.append("    rid: ").append(toIndentedString(rid)).append("\n");
    sb.append("    name: ").append(toIndentedString(name)).append("\n");
    sb.append("    revision: ").append(toIndentedString(revision)).append("\n");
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
