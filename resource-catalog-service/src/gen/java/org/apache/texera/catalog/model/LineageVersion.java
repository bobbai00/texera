// Generated from the Texera API contract (api/) by openapi-generator. Do not edit.
package org.apache.texera.catalog.model;

import java.time.OffsetDateTime;

import java.util.Objects;
import com.fasterxml.jackson.annotation.JsonProperty;
import com.fasterxml.jackson.annotation.JsonCreator;
import com.fasterxml.jackson.annotation.JsonValue;
import com.fasterxml.jackson.annotation.JsonTypeName;

/**
 * A version of a resource on a lineage graph.
 **/

@JsonTypeName("LineageVersion")

public class LineageVersion   {
  private Integer vno;
  private Integer id;
  private String name;
  private OffsetDateTime creationTime;
  private String createdBy;
  private Integer executions;

  public LineageVersion() {
  }

  @JsonCreator
  public LineageVersion(
    @JsonProperty(required = true, value = "vno") Integer vno,
    @JsonProperty(required = true, value = "id") Integer id,
    @JsonProperty(required = true, value = "creationTime") OffsetDateTime creationTime
  ) {
    this.vno = vno;
    this.id = id;
    this.creationTime = creationTime;
  }

  /**
   * The number of a version within its resource, starting at 1.
   **/
  public LineageVersion vno(Integer vno) {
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
   * The version&#39;s own id, by which its resource&#39;s page shows it: a dataset&#39;s, a model&#39;s or a kept result&#39;s version id, or a workflow&#39;s version id.
   **/
  public LineageVersion id(Integer id) {
    this.id = id;
    return this;
  }

  
  @JsonProperty(required = true, value = "id")
  public Integer getId() {
    return id;
  }

  @JsonProperty(required = true, value = "id")
  public void setId(Integer id) {
    this.id = id;
  }

  /**
   * The name the version was given, where it has one, as a dataset&#39;s or a model&#39;s version has.
   **/
  public LineageVersion name(String name) {
    this.name = name;
    return this;
  }

  
  @JsonProperty("name")
  public String getName() {
    return name;
  }

  @JsonProperty("name")
  public void setName(String name) {
    this.name = name;
  }

  /**
   * When the version was made.
   **/
  public LineageVersion creationTime(OffsetDateTime creationTime) {
    this.creationTime = creationTime;
    return this;
  }

  
  @JsonProperty(required = true, value = "creationTime")
  public OffsetDateTime getCreationTime() {
    return creationTime;
  }

  @JsonProperty(required = true, value = "creationTime")
  public void setCreationTime(OffsetDateTime creationTime) {
    this.creationTime = creationTime;
  }

  /**
   * Who made it, by name, where the version records it.
   **/
  public LineageVersion createdBy(String createdBy) {
    this.createdBy = createdBy;
    return this;
  }

  
  @JsonProperty("createdBy")
  public String getCreatedBy() {
    return createdBy;
  }

  @JsonProperty("createdBy")
  public void setCreatedBy(String createdBy) {
    this.createdBy = createdBy;
  }

  /**
   * For a workflow version: how many executions of it there are. The graph has the newest of them.
   **/
  public LineageVersion executions(Integer executions) {
    this.executions = executions;
    return this;
  }

  
  @JsonProperty("executions")
  public Integer getExecutions() {
    return executions;
  }

  @JsonProperty("executions")
  public void setExecutions(Integer executions) {
    this.executions = executions;
  }


  @Override
  public boolean equals(Object o) {
    if (this == o) {
      return true;
    }
    if (o == null || getClass() != o.getClass()) {
      return false;
    }
    LineageVersion lineageVersion = (LineageVersion) o;
    return Objects.equals(this.vno, lineageVersion.vno) &&
        Objects.equals(this.id, lineageVersion.id) &&
        Objects.equals(this.name, lineageVersion.name) &&
        Objects.equals(this.creationTime, lineageVersion.creationTime) &&
        Objects.equals(this.createdBy, lineageVersion.createdBy) &&
        Objects.equals(this.executions, lineageVersion.executions);
  }

  @Override
  public int hashCode() {
    return Objects.hash(vno, id, name, creationTime, createdBy, executions);
  }

  @Override
  public String toString() {
    StringBuilder sb = new StringBuilder();
    sb.append("class LineageVersion {\n");
    
    sb.append("    vno: ").append(toIndentedString(vno)).append("\n");
    sb.append("    id: ").append(toIndentedString(id)).append("\n");
    sb.append("    name: ").append(toIndentedString(name)).append("\n");
    sb.append("    creationTime: ").append(toIndentedString(creationTime)).append("\n");
    sb.append("    createdBy: ").append(toIndentedString(createdBy)).append("\n");
    sb.append("    executions: ").append(toIndentedString(executions)).append("\n");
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
