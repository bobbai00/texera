// Generated from the Texera API contract (api/) by openapi-generator. Do not edit.
package org.apache.texera.catalog.model;

import org.apache.texera.catalog.model.Version;

import java.util.Objects;
import com.fasterxml.jackson.annotation.JsonProperty;
import com.fasterxml.jackson.annotation.JsonCreator;
import com.fasterxml.jackson.annotation.JsonValue;
import com.fasterxml.jackson.annotation.JsonTypeName;

/**
 * What one output port of an operation gave in an execution.
 **/

@JsonTypeName("OperatorOutput")

public class OperatorOutput   {
  private String node;
  private Integer port;
  private Long rows;
  private Integer reusedFrom;
  private Version version;

  public OperatorOutput() {
  }

  @JsonCreator
  public OperatorOutput(
    @JsonProperty(required = true, value = "node") String node,
    @JsonProperty(required = true, value = "port") Integer port
  ) {
    this.node = node;
    this.port = port;
  }

  /**
   * The result, by its id in the version.
   **/
  public OperatorOutput node(String node) {
    this.node = node;
    return this;
  }

  
  @JsonProperty(required = true, value = "node")
  public String getNode() {
    return node;
  }

  @JsonProperty(required = true, value = "node")
  public void setNode(String node) {
    this.node = node;
  }

  /**
   * The output port, counting from 0.
   **/
  public OperatorOutput port(Integer port) {
    this.port = port;
    return this;
  }

  
  @JsonProperty(required = true, value = "port")
  public Integer getPort() {
    return port;
  }

  @JsonProperty(required = true, value = "port")
  public void setPort(Integer port) {
    this.port = port;
  }

  /**
   * How many rows it has, once it is complete.
   **/
  public OperatorOutput rows(Long rows) {
    this.rows = rows;
    return this;
  }

  
  @JsonProperty("rows")
  public Long getRows() {
    return rows;
  }

  @JsonProperty("rows")
  public void setRows(Long rows) {
    this.rows = rows;
  }

  /**
   * The earlier execution whose kept result this one reused, where it did not compute it.
   **/
  public OperatorOutput reusedFrom(Integer reusedFrom) {
    this.reusedFrom = reusedFrom;
    return this;
  }

  
  @JsonProperty("reusedFrom")
  public Integer getReusedFrom() {
    return reusedFrom;
  }

  @JsonProperty("reusedFrom")
  public void setReusedFrom(Integer reusedFrom) {
    this.reusedFrom = reusedFrom;
  }

  /**
   * The version of the kept result it became, where the workflow keeps the result and this execution computed it anew.
   **/
  public OperatorOutput version(Version version) {
    this.version = version;
    return this;
  }

  
  @JsonProperty("version")
  public Version getVersion() {
    return version;
  }

  @JsonProperty("version")
  public void setVersion(Version version) {
    this.version = version;
  }


  @Override
  public boolean equals(Object o) {
    if (this == o) {
      return true;
    }
    if (o == null || getClass() != o.getClass()) {
      return false;
    }
    OperatorOutput operatorOutput = (OperatorOutput) o;
    return Objects.equals(this.node, operatorOutput.node) &&
        Objects.equals(this.port, operatorOutput.port) &&
        Objects.equals(this.rows, operatorOutput.rows) &&
        Objects.equals(this.reusedFrom, operatorOutput.reusedFrom) &&
        Objects.equals(this.version, operatorOutput.version);
  }

  @Override
  public int hashCode() {
    return Objects.hash(node, port, rows, reusedFrom, version);
  }

  @Override
  public String toString() {
    StringBuilder sb = new StringBuilder();
    sb.append("class OperatorOutput {\n");
    
    sb.append("    node: ").append(toIndentedString(node)).append("\n");
    sb.append("    port: ").append(toIndentedString(port)).append("\n");
    sb.append("    rows: ").append(toIndentedString(rows)).append("\n");
    sb.append("    reusedFrom: ").append(toIndentedString(reusedFrom)).append("\n");
    sb.append("    version: ").append(toIndentedString(version)).append("\n");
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
