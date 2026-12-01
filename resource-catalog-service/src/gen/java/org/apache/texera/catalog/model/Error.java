// Generated from the Texera API contract (api/) by openapi-generator. Do not edit.
package org.apache.texera.catalog.model;


import java.util.Objects;
import com.fasterxml.jackson.annotation.JsonProperty;
import com.fasterxml.jackson.annotation.JsonCreator;
import com.fasterxml.jackson.annotation.JsonValue;
import com.fasterxml.jackson.annotation.JsonTypeName;

/**
 * What a request that failed is answered with, whatever its status.
 **/

@JsonTypeName("Error")

public class Error   {
  private String code;
  private String message;

  public Error() {
  }

  @JsonCreator
  public Error(
    @JsonProperty(required = true, value = "code") String code,
    @JsonProperty(required = true, value = "message") String message
  ) {
    this.code = code;
    this.message = message;
  }

  /**
   * A short, stable word for what went wrong, for code to read, such as &#x60;not_found&#x60;.
   **/
  public Error code(String code) {
    this.code = code;
    return this;
  }

  
  @JsonProperty(required = true, value = "code")
  public String getCode() {
    return code;
  }

  @JsonProperty(required = true, value = "code")
  public void setCode(String code) {
    this.code = code;
  }

  /**
   * What went wrong, for a person to read.
   **/
  public Error message(String message) {
    this.message = message;
    return this;
  }

  
  @JsonProperty(required = true, value = "message")
  public String getMessage() {
    return message;
  }

  @JsonProperty(required = true, value = "message")
  public void setMessage(String message) {
    this.message = message;
  }


  @Override
  public boolean equals(Object o) {
    if (this == o) {
      return true;
    }
    if (o == null || getClass() != o.getClass()) {
      return false;
    }
    Error error = (Error) o;
    return Objects.equals(this.code, error.code) &&
        Objects.equals(this.message, error.message);
  }

  @Override
  public int hashCode() {
    return Objects.hash(code, message);
  }

  @Override
  public String toString() {
    StringBuilder sb = new StringBuilder();
    sb.append("class Error {\n");
    
    sb.append("    code: ").append(toIndentedString(code)).append("\n");
    sb.append("    message: ").append(toIndentedString(message)).append("\n");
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
