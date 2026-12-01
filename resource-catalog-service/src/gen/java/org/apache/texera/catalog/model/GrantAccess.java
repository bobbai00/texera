// Generated from the Texera API contract (api/) by openapi-generator. Do not edit.
package org.apache.texera.catalog.model;

import org.apache.texera.catalog.model.Privilege;

import java.util.Objects;
import com.fasterxml.jackson.annotation.JsonProperty;
import com.fasterxml.jackson.annotation.JsonCreator;
import com.fasterxml.jackson.annotation.JsonValue;
import com.fasterxml.jackson.annotation.JsonTypeName;

/**
 * What to give a user on a resource.
 **/

@JsonTypeName("GrantAccess")

public class GrantAccess   {
  private Privilege privilege;

  public GrantAccess() {
  }

  @JsonCreator
  public GrantAccess(
    @JsonProperty(required = true, value = "privilege") Privilege privilege
  ) {
    this.privilege = privilege;
  }

  /**
   **/
  public GrantAccess privilege(Privilege privilege) {
    this.privilege = privilege;
    return this;
  }

  
  @JsonProperty(required = true, value = "privilege")
  public Privilege getPrivilege() {
    return privilege;
  }

  @JsonProperty(required = true, value = "privilege")
  public void setPrivilege(Privilege privilege) {
    this.privilege = privilege;
  }


  @Override
  public boolean equals(Object o) {
    if (this == o) {
      return true;
    }
    if (o == null || getClass() != o.getClass()) {
      return false;
    }
    GrantAccess grantAccess = (GrantAccess) o;
    return Objects.equals(this.privilege, grantAccess.privilege);
  }

  @Override
  public int hashCode() {
    return Objects.hash(privilege);
  }

  @Override
  public String toString() {
    StringBuilder sb = new StringBuilder();
    sb.append("class GrantAccess {\n");
    
    sb.append("    privilege: ").append(toIndentedString(privilege)).append("\n");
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
