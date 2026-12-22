// Generated from the Texera API contract (api/) by openapi-generator. Do not edit.
package org.apache.texera.common.compiler.workflow;

import org.apache.texera.common.compiler.workflow.Point;

import java.util.Objects;
import com.fasterxml.jackson.annotation.JsonProperty;
import com.fasterxml.jackson.annotation.JsonCreator;
import com.fasterxml.jackson.annotation.JsonValue;
import com.fasterxml.jackson.annotation.JsonTypeName;

/**
 * A version of a result another workflow keeps, or this one, on a workflow. It names the version by its ids; the compiler reads the table the version holds, and a data port reads it as it reads a result made on the workflow.
 **/

@JsonTypeName("ResultVersionNode")

public class ResultVersionNode   {
  private String id;
  private Integer rid;
  private Integer vno;
  private Point position;

  public ResultVersionNode() {
  }

  @JsonCreator
  public ResultVersionNode(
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
  public ResultVersionNode id(String id) {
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
   * The result.
   **/
  public ResultVersionNode rid(Integer rid) {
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
   * The version&#39;s number among the result&#39;s versions.
   **/
  public ResultVersionNode vno(Integer vno) {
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
  public ResultVersionNode position(Point position) {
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
    ResultVersionNode resultVersionNode = (ResultVersionNode) o;
    return Objects.equals(this.id, resultVersionNode.id) &&
        Objects.equals(this.rid, resultVersionNode.rid) &&
        Objects.equals(this.vno, resultVersionNode.vno) &&
        Objects.equals(this.position, resultVersionNode.position);
  }

  @Override
  public int hashCode() {
    return Objects.hash(id, rid, vno, position);
  }

  @Override
  public String toString() {
    StringBuilder sb = new StringBuilder();
    sb.append("class ResultVersionNode {\n");
    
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
