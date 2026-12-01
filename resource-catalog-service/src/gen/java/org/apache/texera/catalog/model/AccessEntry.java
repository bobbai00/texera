// Generated from the Texera API contract (api/) by openapi-generator. Do not edit.
package org.apache.texera.catalog.model;

import org.apache.texera.catalog.model.Privilege;
import org.apache.texera.catalog.model.UserRef;

import java.util.Objects;
import com.fasterxml.jackson.annotation.JsonProperty;
import com.fasterxml.jackson.annotation.JsonCreator;
import com.fasterxml.jackson.annotation.JsonValue;
import com.fasterxml.jackson.annotation.JsonTypeName;

/**
 * One user a resource is shared with, and what they were given.
 **/

@JsonTypeName("AccessEntry")

public class AccessEntry   {
  private UserRef user;
  private Privilege privilege;

  public AccessEntry() {
  }

  @JsonCreator
  public AccessEntry(
    @JsonProperty(required = true, value = "user") UserRef user,
    @JsonProperty(required = true, value = "privilege") Privilege privilege
  ) {
    this.user = user;
    this.privilege = privilege;
  }

  /**
   **/
  public AccessEntry user(UserRef user) {
    this.user = user;
    return this;
  }

  
  @JsonProperty(required = true, value = "user")
  public UserRef getUser() {
    return user;
  }

  @JsonProperty(required = true, value = "user")
  public void setUser(UserRef user) {
    this.user = user;
  }

  /**
   **/
  public AccessEntry privilege(Privilege privilege) {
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
    AccessEntry accessEntry = (AccessEntry) o;
    return Objects.equals(this.user, accessEntry.user) &&
        Objects.equals(this.privilege, accessEntry.privilege);
  }

  @Override
  public int hashCode() {
    return Objects.hash(user, privilege);
  }

  @Override
  public String toString() {
    StringBuilder sb = new StringBuilder();
    sb.append("class AccessEntry {\n");
    
    sb.append("    user: ").append(toIndentedString(user)).append("\n");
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
