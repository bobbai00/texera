// Generated from the Texera API contract (api/) by openapi-generator. Do not edit.
package org.apache.texera.catalog.model;

import org.apache.texera.catalog.model.Resource;

import java.util.Objects;
import com.fasterxml.jackson.annotation.JsonProperty;
import com.fasterxml.jackson.annotation.JsonCreator;
import com.fasterxml.jackson.annotation.JsonValue;
import com.fasterxml.jackson.annotation.JsonTypeName;

/**
 * A resource that a conversation read.
 **/

@JsonTypeName("ReadResource")

public class ReadResource   {
  private Resource resource;
  private Integer vno;

  public ReadResource() {
  }

  @JsonCreator
  public ReadResource(
    @JsonProperty(required = true, value = "resource") Resource resource
  ) {
    this.resource = resource;
  }

  /**
   **/
  public ReadResource resource(Resource resource) {
    this.resource = resource;
    return this;
  }

  
  @JsonProperty(required = true, value = "resource")
  public Resource getResource() {
    return resource;
  }

  @JsonProperty(required = true, value = "resource")
  public void setResource(Resource resource) {
    this.resource = resource;
  }

  /**
   * The version it read, where it read one.
   **/
  public ReadResource vno(Integer vno) {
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
    ReadResource readResource = (ReadResource) o;
    return Objects.equals(this.resource, readResource.resource) &&
        Objects.equals(this.vno, readResource.vno);
  }

  @Override
  public int hashCode() {
    return Objects.hash(resource, vno);
  }

  @Override
  public String toString() {
    StringBuilder sb = new StringBuilder();
    sb.append("class ReadResource {\n");
    
    sb.append("    resource: ").append(toIndentedString(resource)).append("\n");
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
