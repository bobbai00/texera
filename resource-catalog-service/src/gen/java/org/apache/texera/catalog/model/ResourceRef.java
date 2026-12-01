// Generated from the Texera API contract (api/) by openapi-generator. Do not edit.
package org.apache.texera.catalog.model;

import org.apache.texera.catalog.model.ResourceKind;

import java.util.Objects;
import com.fasterxml.jackson.annotation.JsonProperty;
import com.fasterxml.jackson.annotation.JsonCreator;
import com.fasterxml.jackson.annotation.JsonValue;
import com.fasterxml.jackson.annotation.JsonTypeName;

/**
 * A resource by its rid, with its kind and its name: enough to show it and to link to it.
 **/

@JsonTypeName("ResourceRef")

public class ResourceRef   {
  private Integer rid;
  private ResourceKind kind;
  private String name;

  public ResourceRef() {
  }

  @JsonCreator
  public ResourceRef(
    @JsonProperty(required = true, value = "rid") Integer rid,
    @JsonProperty(required = true, value = "kind") ResourceKind kind,
    @JsonProperty(required = true, value = "name") String name
  ) {
    this.rid = rid;
    this.kind = kind;
    this.name = name;
  }

  /**
   * The id of a resource. One sequence numbers the resources of every kind, so a rid names one resource whatever its kind.
   **/
  public ResourceRef rid(Integer rid) {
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
   **/
  public ResourceRef kind(ResourceKind kind) {
    this.kind = kind;
    return this;
  }

  
  @JsonProperty(required = true, value = "kind")
  public ResourceKind getKind() {
    return kind;
  }

  @JsonProperty(required = true, value = "kind")
  public void setKind(ResourceKind kind) {
    this.kind = kind;
  }

  /**
   **/
  public ResourceRef name(String name) {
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


  @Override
  public boolean equals(Object o) {
    if (this == o) {
      return true;
    }
    if (o == null || getClass() != o.getClass()) {
      return false;
    }
    ResourceRef resourceRef = (ResourceRef) o;
    return Objects.equals(this.rid, resourceRef.rid) &&
        Objects.equals(this.kind, resourceRef.kind) &&
        Objects.equals(this.name, resourceRef.name);
  }

  @Override
  public int hashCode() {
    return Objects.hash(rid, kind, name);
  }

  @Override
  public String toString() {
    StringBuilder sb = new StringBuilder();
    sb.append("class ResourceRef {\n");
    
    sb.append("    rid: ").append(toIndentedString(rid)).append("\n");
    sb.append("    kind: ").append(toIndentedString(kind)).append("\n");
    sb.append("    name: ").append(toIndentedString(name)).append("\n");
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
