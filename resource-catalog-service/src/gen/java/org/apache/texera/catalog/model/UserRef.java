// Generated from the Texera API contract (api/) by openapi-generator. Do not edit.
package org.apache.texera.catalog.model;


import java.util.Objects;
import com.fasterxml.jackson.annotation.JsonProperty;
import com.fasterxml.jackson.annotation.JsonCreator;
import com.fasterxml.jackson.annotation.JsonValue;
import com.fasterxml.jackson.annotation.JsonTypeName;

/**
 * A user, as much as another user may see of them.
 **/

@JsonTypeName("UserRef")

public class UserRef   {
  private Integer uid;
  private String name;
  private String email;

  public UserRef() {
  }

  @JsonCreator
  public UserRef(
    @JsonProperty(required = true, value = "uid") Integer uid,
    @JsonProperty(required = true, value = "name") String name
  ) {
    this.uid = uid;
    this.name = name;
  }

  /**
   * The id of a user.
   **/
  public UserRef uid(Integer uid) {
    this.uid = uid;
    return this;
  }

  
  @JsonProperty(required = true, value = "uid")
  public Integer getUid() {
    return uid;
  }

  @JsonProperty(required = true, value = "uid")
  public void setUid(Integer uid) {
    this.uid = uid;
  }

  /**
   * The name the user goes by.
   **/
  public UserRef name(String name) {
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
   **/
  public UserRef email(String email) {
    this.email = email;
    return this;
  }

  
  @JsonProperty("email")
  public String getEmail() {
    return email;
  }

  @JsonProperty("email")
  public void setEmail(String email) {
    this.email = email;
  }


  @Override
  public boolean equals(Object o) {
    if (this == o) {
      return true;
    }
    if (o == null || getClass() != o.getClass()) {
      return false;
    }
    UserRef userRef = (UserRef) o;
    return Objects.equals(this.uid, userRef.uid) &&
        Objects.equals(this.name, userRef.name) &&
        Objects.equals(this.email, userRef.email);
  }

  @Override
  public int hashCode() {
    return Objects.hash(uid, name, email);
  }

  @Override
  public String toString() {
    StringBuilder sb = new StringBuilder();
    sb.append("class UserRef {\n");
    
    sb.append("    uid: ").append(toIndentedString(uid)).append("\n");
    sb.append("    name: ").append(toIndentedString(name)).append("\n");
    sb.append("    email: ").append(toIndentedString(email)).append("\n");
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
