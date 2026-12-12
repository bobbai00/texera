// Generated from the Texera API contract (api/) by openapi-generator. Do not edit.
package org.apache.texera.catalog.model;


import java.util.Objects;
import com.fasterxml.jackson.annotation.JsonProperty;
import com.fasterxml.jackson.annotation.JsonCreator;
import com.fasterxml.jackson.annotation.JsonValue;
import com.fasterxml.jackson.annotation.JsonTypeName;

/**
 * The version a new environment or version is based on.
 **/

@JsonTypeName("EnvironmentBase")

public class EnvironmentBase   {
  private Integer rid;
  private Integer vno;

  public EnvironmentBase() {
  }

  @JsonCreator
  public EnvironmentBase(
    @JsonProperty(required = true, value = "rid") Integer rid
  ) {
    this.rid = rid;
  }

  /**
   * The rid of the environment it is based on, which the caller must be able to read.
   **/
  public EnvironmentBase rid(Integer rid) {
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
   * The number of that environment&#39;s version. Left out, its newest.
   **/
  public EnvironmentBase vno(Integer vno) {
    this.vno = vno;
    return this;
  }

  
  @JsonProperty("vno")
  public Integer getVno() {
    return vno;
  }

  @JsonProperty("vno")
  public void setVno(Integer vno) {
    this.vno = vno;
  }


  @Override
  public boolean equals(Object o) {
    if (this == o) {
      return true;
    }
    if (o == null || getClass() != o.getClass()) {
      return false;
    }
    EnvironmentBase environmentBase = (EnvironmentBase) o;
    return Objects.equals(this.rid, environmentBase.rid) &&
        Objects.equals(this.vno, environmentBase.vno);
  }

  @Override
  public int hashCode() {
    return Objects.hash(rid, vno);
  }

  @Override
  public String toString() {
    StringBuilder sb = new StringBuilder();
    sb.append("class EnvironmentBase {\n");
    
    sb.append("    rid: ").append(toIndentedString(rid)).append("\n");
    sb.append("    vno: ").append(toIndentedString(vno)).append("\n");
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
