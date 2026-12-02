// Generated from the Texera API contract (api/) by openapi-generator. Do not edit.
package org.apache.texera.catalog.model;


import java.util.Objects;
import com.fasterxml.jackson.annotation.JsonProperty;
import com.fasterxml.jackson.annotation.JsonCreator;
import com.fasterxml.jackson.annotation.JsonValue;
import com.fasterxml.jackson.annotation.JsonTypeName;

/**
 * A result an execution kept: what one output port of an operator gave.
 **/

@JsonTypeName("LineageResult")

public class LineageResult   {
  private Integer eid;
  private String operatorId;
  private String operatorName;
  private Integer port;
  private Long rows;
  private Integer reusedFrom;

  public LineageResult() {
  }

  @JsonCreator
  public LineageResult(
    @JsonProperty(required = true, value = "eid") Integer eid,
    @JsonProperty(required = true, value = "operatorId") String operatorId,
    @JsonProperty(required = true, value = "operatorName") String operatorName,
    @JsonProperty(required = true, value = "port") Integer port
  ) {
    this.eid = eid;
    this.operatorId = operatorId;
    this.operatorName = operatorName;
    this.port = port;
  }

  /**
   * The execution that kept it.
   **/
  public LineageResult eid(Integer eid) {
    this.eid = eid;
    return this;
  }

  
  @JsonProperty(required = true, value = "eid")
  public Integer getEid() {
    return eid;
  }

  @JsonProperty(required = true, value = "eid")
  public void setEid(Integer eid) {
    this.eid = eid;
  }

  /**
   **/
  public LineageResult operatorId(String operatorId) {
    this.operatorId = operatorId;
    return this;
  }

  
  @JsonProperty(required = true, value = "operatorId")
  public String getOperatorId() {
    return operatorId;
  }

  @JsonProperty(required = true, value = "operatorId")
  public void setOperatorId(String operatorId) {
    this.operatorId = operatorId;
  }

  /**
   * The operator&#39;s name, as the version that was executed has it, or its type.
   **/
  public LineageResult operatorName(String operatorName) {
    this.operatorName = operatorName;
    return this;
  }

  
  @JsonProperty(required = true, value = "operatorName")
  public String getOperatorName() {
    return operatorName;
  }

  @JsonProperty(required = true, value = "operatorName")
  public void setOperatorName(String operatorName) {
    this.operatorName = operatorName;
  }

  /**
   * The output port it came out of, counting from 0.
   **/
  public LineageResult port(Integer port) {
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
  public LineageResult rows(Long rows) {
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
   * The execution it was reused from, when it was not computed in this one.
   **/
  public LineageResult reusedFrom(Integer reusedFrom) {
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


  @Override
  public boolean equals(Object o) {
    if (this == o) {
      return true;
    }
    if (o == null || getClass() != o.getClass()) {
      return false;
    }
    LineageResult lineageResult = (LineageResult) o;
    return Objects.equals(this.eid, lineageResult.eid) &&
        Objects.equals(this.operatorId, lineageResult.operatorId) &&
        Objects.equals(this.operatorName, lineageResult.operatorName) &&
        Objects.equals(this.port, lineageResult.port) &&
        Objects.equals(this.rows, lineageResult.rows) &&
        Objects.equals(this.reusedFrom, lineageResult.reusedFrom);
  }

  @Override
  public int hashCode() {
    return Objects.hash(eid, operatorId, operatorName, port, rows, reusedFrom);
  }

  @Override
  public String toString() {
    StringBuilder sb = new StringBuilder();
    sb.append("class LineageResult {\n");
    
    sb.append("    eid: ").append(toIndentedString(eid)).append("\n");
    sb.append("    operatorId: ").append(toIndentedString(operatorId)).append("\n");
    sb.append("    operatorName: ").append(toIndentedString(operatorName)).append("\n");
    sb.append("    port: ").append(toIndentedString(port)).append("\n");
    sb.append("    rows: ").append(toIndentedString(rows)).append("\n");
    sb.append("    reusedFrom: ").append(toIndentedString(reusedFrom)).append("\n");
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
