// Generated from the Texera API contract (api/) by openapi-generator. Do not edit.
package org.apache.texera.common.compiler.workflow;

import org.apache.texera.common.compiler.workflow.Point;

import java.util.Objects;
import com.fasterxml.jackson.annotation.JsonProperty;
import com.fasterxml.jackson.annotation.JsonCreator;
import com.fasterxml.jackson.annotation.JsonValue;
import com.fasterxml.jackson.annotation.JsonTypeName;

/**
 * A version of a dataset or of a model on a workflow. It names the version by its ids, which a rename leaves as they are; the compiler finds the path its operators name it with. A read of it names the file it reads.
 **/

@JsonTypeName("VersionNode")

public class VersionNode   {
  private String id;
  private Integer rid;
  private Integer vno;
  private Point position;

  public VersionNode() {
  }

  @JsonCreator
  public VersionNode(
    @JsonProperty(required = true, value = "id") String id,
    @JsonProperty(required = true, value = "rid") Integer rid,
    @JsonProperty(required = true, value = "vno") Integer vno,
    @JsonProperty(required = true, value = "position") Point position
  ) {
    this.id = id;
    this.rid = rid;
    this.vno = vno;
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
   * The dataset or the model.
   **/
  public VersionNode rid(Integer rid) {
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
   * The version&#39;s number among the resource&#39;s versions.
   **/
  public VersionNode vno(Integer vno) {
    this.vno = vno;
    return this;
  }

  
  @JsonProperty(required = true, value = "vno")
  public Integer getVno() {
    return vno;
  }

  @JsonProperty(required = true, value = "vno")
  public void setVno(Integer vno) {
    this.vno = vno;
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
        Objects.equals(this.rid, versionNode.rid) &&
        Objects.equals(this.vno, versionNode.vno) &&
        Objects.equals(this.position, versionNode.position);
  }

  @Override
  public int hashCode() {
    return Objects.hash(id, rid, vno, position);
  }

  @Override
  public String toString() {
    StringBuilder sb = new StringBuilder();
    sb.append("class VersionNode {\n");
    
    sb.append("    id: ").append(toIndentedString(id)).append("\n");
    sb.append("    rid: ").append(toIndentedString(rid)).append("\n");
    sb.append("    vno: ").append(toIndentedString(vno)).append("\n");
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
