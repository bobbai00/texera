// Generated from the Texera API contract (api/) by openapi-generator. Do not edit.
package org.apache.texera.common.compiler.workflow;

import org.apache.texera.common.compiler.workflow.Point;

import java.util.Objects;
import com.fasterxml.jackson.annotation.JsonProperty;
import com.fasterxml.jackson.annotation.JsonCreator;
import com.fasterxml.jackson.annotation.JsonValue;
import com.fasterxml.jackson.annotation.JsonTypeName;

/**
 * What one output port of an operation makes. Each output port of each operation makes one result, which comes and goes with the operation: the operation and the port are its one \&quot;makes\&quot; edge.
 **/

@JsonTypeName("ResultNode")

public class ResultNode   {
  private String id;
  private String operation;
  private String port;
  private Boolean kept;
  private Point position;

  public ResultNode() {
  }

  @JsonCreator
  public ResultNode(
    @JsonProperty(required = true, value = "id") String id,
    @JsonProperty(required = true, value = "operation") String operation,
    @JsonProperty(required = true, value = "port") String port,
    @JsonProperty(required = true, value = "kept") Boolean kept,
    @JsonProperty(required = true, value = "position") Point position
  ) {
    this.id = id;
    this.operation = operation;
    this.port = port;
    this.kept = kept;
    this.position = position;
  }

  /**
   * Its id on the workflow.
   **/
  public ResultNode id(String id) {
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
   * The operation that makes it, by its id.
   **/
  public ResultNode operation(String operation) {
    this.operation = operation;
    return this;
  }

  
  @JsonProperty(required = true, value = "operation")
  public String getOperation() {
    return operation;
  }

  @JsonProperty(required = true, value = "operation")
  public void setOperation(String operation) {
    this.operation = operation;
  }

  /**
   * The output port that makes it, by the port&#39;s id.
   **/
  public ResultNode port(String port) {
    this.port = port;
    return this;
  }

  
  @JsonProperty(required = true, value = "port")
  public String getPort() {
    return port;
  }

  @JsonProperty(required = true, value = "port")
  public void setPort(String port) {
    this.port = port;
  }

  /**
   * Whether the workflow keeps it: each execution that computes it anew adds a version of it, which stays, to be looked at or read by another workflow.
   **/
  public ResultNode kept(Boolean kept) {
    this.kept = kept;
    return this;
  }

  
  @JsonProperty(required = true, value = "kept")
  public Boolean getKept() {
    return kept;
  }

  @JsonProperty(required = true, value = "kept")
  public void setKept(Boolean kept) {
    this.kept = kept;
  }

  /**
   **/
  public ResultNode position(Point position) {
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
    ResultNode resultNode = (ResultNode) o;
    return Objects.equals(this.id, resultNode.id) &&
        Objects.equals(this.operation, resultNode.operation) &&
        Objects.equals(this.port, resultNode.port) &&
        Objects.equals(this.kept, resultNode.kept) &&
        Objects.equals(this.position, resultNode.position);
  }

  @Override
  public int hashCode() {
    return Objects.hash(id, operation, port, kept, position);
  }

  @Override
  public String toString() {
    StringBuilder sb = new StringBuilder();
    sb.append("class ResultNode {\n");
    
    sb.append("    id: ").append(toIndentedString(id)).append("\n");
    sb.append("    operation: ").append(toIndentedString(operation)).append("\n");
    sb.append("    port: ").append(toIndentedString(port)).append("\n");
    sb.append("    kept: ").append(toIndentedString(kept)).append("\n");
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
