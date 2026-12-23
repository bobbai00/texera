// Generated from the Texera API contract (api/) by openapi-generator. Do not edit.
package org.apache.texera.catalog.model;


import java.util.Objects;
import com.fasterxml.jackson.annotation.JsonProperty;
import com.fasterxml.jackson.annotation.JsonCreator;
import com.fasterxml.jackson.annotation.JsonValue;
import com.fasterxml.jackson.annotation.JsonTypeName;

/**
 * A type an operation can have.
 **/

@JsonTypeName("OperatorType")

public class OperatorType   {
  private String operatorType;
  private String name;
  private String description;

  public OperatorType() {
  }

  @JsonCreator
  public OperatorType(
    @JsonProperty(required = true, value = "operatorType") String operatorType,
    @JsonProperty(required = true, value = "name") String name,
    @JsonProperty(required = true, value = "description") String description
  ) {
    this.operatorType = operatorType;
    this.name = name;
    this.description = description;
  }

  /**
   * The type, as an operation names it.
   **/
  public OperatorType operatorType(String operatorType) {
    this.operatorType = operatorType;
    return this;
  }

  
  @JsonProperty(required = true, value = "operatorType")
  public String getOperatorType() {
    return operatorType;
  }

  @JsonProperty(required = true, value = "operatorType")
  public void setOperatorType(String operatorType) {
    this.operatorType = operatorType;
  }

  /**
   * What a person calls it.
   **/
  public OperatorType name(String name) {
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
   * What an operation of the type does.
   **/
  public OperatorType description(String description) {
    this.description = description;
    return this;
  }

  
  @JsonProperty(required = true, value = "description")
  public String getDescription() {
    return description;
  }

  @JsonProperty(required = true, value = "description")
  public void setDescription(String description) {
    this.description = description;
  }


  @Override
  public boolean equals(Object o) {
    if (this == o) {
      return true;
    }
    if (o == null || getClass() != o.getClass()) {
      return false;
    }
    OperatorType operatorType = (OperatorType) o;
    return Objects.equals(this.operatorType, operatorType.operatorType) &&
        Objects.equals(this.name, operatorType.name) &&
        Objects.equals(this.description, operatorType.description);
  }

  @Override
  public int hashCode() {
    return Objects.hash(operatorType, name, description);
  }

  @Override
  public String toString() {
    StringBuilder sb = new StringBuilder();
    sb.append("class OperatorType {\n");
    
    sb.append("    operatorType: ").append(toIndentedString(operatorType)).append("\n");
    sb.append("    name: ").append(toIndentedString(name)).append("\n");
    sb.append("    description: ").append(toIndentedString(description)).append("\n");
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
