// Generated from the Texera API contract (api/) by openapi-generator. Do not edit.
package org.apache.texera.catalog.model;


import java.util.Objects;
import com.fasterxml.jackson.annotation.JsonProperty;
import com.fasterxml.jackson.annotation.JsonCreator;
import com.fasterxml.jackson.annotation.JsonValue;
import com.fasterxml.jackson.annotation.JsonTypeName;

/**
 * An environment version by its environment and its number: enough to show it and to link to it.
 **/

@JsonTypeName("EnvironmentVersionRef")

public class EnvironmentVersionRef   {
  private Integer rid;
  private String name;
  private Integer vno;
  private String builtinKey;

  public EnvironmentVersionRef() {
  }

  @JsonCreator
  public EnvironmentVersionRef(
    @JsonProperty(required = true, value = "rid") Integer rid,
    @JsonProperty(required = true, value = "name") String name,
    @JsonProperty(required = true, value = "vno") Integer vno
  ) {
    this.rid = rid;
    this.name = name;
    this.vno = vno;
  }

  /**
   * The rid of the environment.
   **/
  public EnvironmentVersionRef rid(Integer rid) {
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
   * The name of the environment.
   **/
  public EnvironmentVersionRef name(String name) {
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
   * The number of a version within its resource, starting at 1.
   **/
  public EnvironmentVersionRef vno(Integer vno) {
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
   * The key of the environment, when it comes with Texera: &#x60;default&#x60;, &#x60;plotting&#x60;.
   **/
  public EnvironmentVersionRef builtinKey(String builtinKey) {
    this.builtinKey = builtinKey;
    return this;
  }

  
  @JsonProperty("builtinKey")
  public String getBuiltinKey() {
    return builtinKey;
  }

  @JsonProperty("builtinKey")
  public void setBuiltinKey(String builtinKey) {
    this.builtinKey = builtinKey;
  }


  @Override
  public boolean equals(Object o) {
    if (this == o) {
      return true;
    }
    if (o == null || getClass() != o.getClass()) {
      return false;
    }
    EnvironmentVersionRef environmentVersionRef = (EnvironmentVersionRef) o;
    return Objects.equals(this.rid, environmentVersionRef.rid) &&
        Objects.equals(this.name, environmentVersionRef.name) &&
        Objects.equals(this.vno, environmentVersionRef.vno) &&
        Objects.equals(this.builtinKey, environmentVersionRef.builtinKey);
  }

  @Override
  public int hashCode() {
    return Objects.hash(rid, name, vno, builtinKey);
  }

  @Override
  public String toString() {
    StringBuilder sb = new StringBuilder();
    sb.append("class EnvironmentVersionRef {\n");
    
    sb.append("    rid: ").append(toIndentedString(rid)).append("\n");
    sb.append("    name: ").append(toIndentedString(name)).append("\n");
    sb.append("    vno: ").append(toIndentedString(vno)).append("\n");
    sb.append("    builtinKey: ").append(toIndentedString(builtinKey)).append("\n");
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
