// Generated from the Texera API contract (api/) by openapi-generator. Do not edit.
package org.apache.texera.catalog.model;

import org.apache.texera.catalog.model.AccessLevel;

import java.util.Objects;
import com.fasterxml.jackson.annotation.JsonProperty;
import com.fasterxml.jackson.annotation.JsonCreator;
import com.fasterxml.jackson.annotation.JsonValue;
import com.fasterxml.jackson.annotation.JsonTypeName;

/**
 * The answer to an access check.
 **/

@JsonTypeName("AccessDecision")

public class AccessDecision   {
  private Boolean decision;
  private AccessLevel level;

  public AccessDecision() {
  }

  @JsonCreator
  public AccessDecision(
    @JsonProperty(required = true, value = "decision") Boolean decision,
    @JsonProperty(required = true, value = "level") AccessLevel level
  ) {
    this.decision = decision;
    this.level = level;
  }

  /**
   * Whether the caller holds at least the level asked about.
   **/
  public AccessDecision decision(Boolean decision) {
    this.decision = decision;
    return this;
  }

  
  @JsonProperty(required = true, value = "decision")
  public Boolean getDecision() {
    return decision;
  }

  @JsonProperty(required = true, value = "decision")
  public void setDecision(Boolean decision) {
    this.decision = decision;
  }

  /**
   * The level the caller does hold.
   **/
  public AccessDecision level(AccessLevel level) {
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
    AccessDecision accessDecision = (AccessDecision) o;
    return Objects.equals(this.decision, accessDecision.decision) &&
        Objects.equals(this.level, accessDecision.level);
  }

  @Override
  public int hashCode() {
    return Objects.hash(decision, level);
  }

  @Override
  public String toString() {
    StringBuilder sb = new StringBuilder();
    sb.append("class AccessDecision {\n");
    
    sb.append("    decision: ").append(toIndentedString(decision)).append("\n");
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
