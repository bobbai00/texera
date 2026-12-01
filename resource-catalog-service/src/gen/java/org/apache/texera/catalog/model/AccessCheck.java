// Generated from the Texera API contract (api/) by openapi-generator. Do not edit.
package org.apache.texera.catalog.model;

import org.apache.texera.catalog.model.AccessLevel;

import java.util.Objects;
import com.fasterxml.jackson.annotation.JsonProperty;
import com.fasterxml.jackson.annotation.JsonCreator;
import com.fasterxml.jackson.annotation.JsonValue;
import com.fasterxml.jackson.annotation.JsonTypeName;

/**
 * A question about the caller&#39;s access: do they hold at least this level on this resource?
 **/

@JsonTypeName("AccessCheck")

public class AccessCheck   {
  private Integer rid;
  private AccessLevel level;

  public AccessCheck() {
  }

  @JsonCreator
  public AccessCheck(
    @JsonProperty(required = true, value = "rid") Integer rid,
    @JsonProperty(required = true, value = "level") AccessLevel level
  ) {
    this.rid = rid;
    this.level = level;
  }

  /**
   * The id of a resource. One sequence numbers the resources of every kind, so a rid names one resource whatever its kind.
   **/
  public AccessCheck rid(Integer rid) {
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
   * The level asked about.
   **/
  public AccessCheck level(AccessLevel level) {
    this.level = level;
    return this;
  }

  
  @JsonProperty(required = true, value = "level")
  public AccessLevel getLevel() {
    return level;
  }

  @JsonProperty(required = true, value = "level")
  public void setLevel(AccessLevel level) {
    this.level = level;
  }


  @Override
  public boolean equals(Object o) {
    if (this == o) {
      return true;
    }
    if (o == null || getClass() != o.getClass()) {
      return false;
    }
    AccessCheck accessCheck = (AccessCheck) o;
    return Objects.equals(this.rid, accessCheck.rid) &&
        Objects.equals(this.level, accessCheck.level);
  }

  @Override
  public int hashCode() {
    return Objects.hash(rid, level);
  }

  @Override
  public String toString() {
    StringBuilder sb = new StringBuilder();
    sb.append("class AccessCheck {\n");
    
    sb.append("    rid: ").append(toIndentedString(rid)).append("\n");
    sb.append("    level: ").append(toIndentedString(level)).append("\n");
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
