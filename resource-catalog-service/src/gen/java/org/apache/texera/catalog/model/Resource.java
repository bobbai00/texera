// Generated from the Texera API contract (api/) by openapi-generator. Do not edit.
package org.apache.texera.catalog.model;

import java.time.OffsetDateTime;
import org.apache.texera.catalog.model.AccessLevel;
import org.apache.texera.catalog.model.ResourceKind;
import org.apache.texera.catalog.model.ResourceRef;
import org.apache.texera.catalog.model.UserRef;

import java.util.Objects;
import com.fasterxml.jackson.annotation.JsonProperty;
import com.fasterxml.jackson.annotation.JsonCreator;
import com.fasterxml.jackson.annotation.JsonValue;
import com.fasterxml.jackson.annotation.JsonTypeName;

/**
 * A resource of any kind, with what every kind has in common, as the caller sees it.
 **/

@JsonTypeName("Resource")

public class Resource   {
  private Integer rid;
  private ResourceKind kind;
  private String name;
  private String description;
  private OffsetDateTime creationTime;
  private UserRef createdBy;
  private UserRef owner;
  private Boolean isPublic;
  private ResourceRef createdIn;
  private ResourceRef project;
  private AccessLevel accessLevel;
  private ResourceRef sharedThrough;

  public Resource() {
  }

  @JsonCreator
  public Resource(
    @JsonProperty(required = true, value = "rid") Integer rid,
    @JsonProperty(required = true, value = "kind") ResourceKind kind,
    @JsonProperty(required = true, value = "name") String name,
    @JsonProperty(required = true, value = "creationTime") OffsetDateTime creationTime,
    @JsonProperty(required = true, value = "owner") UserRef owner,
    @JsonProperty(required = true, value = "isPublic") Boolean isPublic,
    @JsonProperty(required = true, value = "accessLevel") AccessLevel accessLevel
  ) {
    this.rid = rid;
    this.kind = kind;
    this.name = name;
    this.creationTime = creationTime;
    this.owner = owner;
    this.isPublic = isPublic;
    this.accessLevel = accessLevel;
  }

  /**
   * The id of a resource. One sequence numbers the resources of every kind, so a rid names one resource whatever its kind.
   **/
  public Resource rid(Integer rid) {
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
  public Resource kind(ResourceKind kind) {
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
  public Resource name(String name) {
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
  public Resource description(String description) {
    this.description = description;
    return this;
  }

  
  @JsonProperty("description")
  public String getDescription() {
    return description;
  }

  @JsonProperty("description")
  public void setDescription(String description) {
    this.description = description;
  }

  /**
   * When the resource was made.
   **/
  public Resource creationTime(OffsetDateTime creationTime) {
    this.creationTime = creationTime;
    return this;
  }

  
  @JsonProperty(required = true, value = "creationTime")
  public OffsetDateTime getCreationTime() {
    return creationTime;
  }

  @JsonProperty(required = true, value = "creationTime")
  public void setCreationTime(OffsetDateTime creationTime) {
    this.creationTime = creationTime;
  }

  /**
   * The user who made the resource, where that is recorded.
   **/
  public Resource createdBy(UserRef createdBy) {
    this.createdBy = createdBy;
    return this;
  }

  
  @JsonProperty("createdBy")
  public UserRef getCreatedBy() {
    return createdBy;
  }

  @JsonProperty("createdBy")
  public void setCreatedBy(UserRef createdBy) {
    this.createdBy = createdBy;
  }

  /**
   * The user who owns the resource.
   **/
  public Resource owner(UserRef owner) {
    this.owner = owner;
    return this;
  }

  
  @JsonProperty(required = true, value = "owner")
  public UserRef getOwner() {
    return owner;
  }

  @JsonProperty(required = true, value = "owner")
  public void setOwner(UserRef owner) {
    this.owner = owner;
  }

  /**
   * Whether every signed-in user may read the resource.
   **/
  public Resource isPublic(Boolean isPublic) {
    this.isPublic = isPublic;
    return this;
  }

  
  @JsonProperty(required = true, value = "isPublic")
  public Boolean getIsPublic() {
    return isPublic;
  }

  @JsonProperty(required = true, value = "isPublic")
  public void setIsPublic(Boolean isPublic) {
    this.isPublic = isPublic;
  }

  /**
   * The conversation that made the resource, for a resource made in one.
   **/
  public Resource createdIn(ResourceRef createdIn) {
    this.createdIn = createdIn;
    return this;
  }

  
  @JsonProperty("createdIn")
  public ResourceRef getCreatedIn() {
    return createdIn;
  }

  @JsonProperty("createdIn")
  public void setCreatedIn(ResourceRef createdIn) {
    this.createdIn = createdIn;
  }

  /**
   * The project the resource is in, for a resource in one.
   **/
  public Resource project(ResourceRef project) {
    this.project = project;
    return this;
  }

  
  @JsonProperty("project")
  public ResourceRef getProject() {
    return project;
  }

  @JsonProperty("project")
  public void setProject(ResourceRef project) {
    this.project = project;
  }

  /**
   * The caller&#39;s own level on the resource.
   **/
  public Resource accessLevel(AccessLevel accessLevel) {
    this.accessLevel = accessLevel;
    return this;
  }

  
  @JsonProperty(required = true, value = "accessLevel")
  public AccessLevel getAccessLevel() {
    return accessLevel;
  }

  @JsonProperty(required = true, value = "accessLevel")
  public void setAccessLevel(AccessLevel accessLevel) {
    this.accessLevel = accessLevel;
  }

  /**
   * The conversation, the session or the project that gives the caller their level, when it comes through one: the resource was made in that conversation or that session, or is in that project, which is shared with the caller.
   **/
  public Resource sharedThrough(ResourceRef sharedThrough) {
    this.sharedThrough = sharedThrough;
    return this;
  }

  
  @JsonProperty("sharedThrough")
  public ResourceRef getSharedThrough() {
    return sharedThrough;
  }

  @JsonProperty("sharedThrough")
  public void setSharedThrough(ResourceRef sharedThrough) {
    this.sharedThrough = sharedThrough;
  }


  @Override
  public boolean equals(Object o) {
    if (this == o) {
      return true;
    }
    if (o == null || getClass() != o.getClass()) {
      return false;
    }
    Resource resource = (Resource) o;
    return Objects.equals(this.rid, resource.rid) &&
        Objects.equals(this.kind, resource.kind) &&
        Objects.equals(this.name, resource.name) &&
        Objects.equals(this.description, resource.description) &&
        Objects.equals(this.creationTime, resource.creationTime) &&
        Objects.equals(this.createdBy, resource.createdBy) &&
        Objects.equals(this.owner, resource.owner) &&
        Objects.equals(this.isPublic, resource.isPublic) &&
        Objects.equals(this.createdIn, resource.createdIn) &&
        Objects.equals(this.project, resource.project) &&
        Objects.equals(this.accessLevel, resource.accessLevel) &&
        Objects.equals(this.sharedThrough, resource.sharedThrough);
  }

  @Override
  public int hashCode() {
    return Objects.hash(rid, kind, name, description, creationTime, createdBy, owner, isPublic, createdIn, project, accessLevel, sharedThrough);
  }

  @Override
  public String toString() {
    StringBuilder sb = new StringBuilder();
    sb.append("class Resource {\n");
    
    sb.append("    rid: ").append(toIndentedString(rid)).append("\n");
    sb.append("    kind: ").append(toIndentedString(kind)).append("\n");
    sb.append("    name: ").append(toIndentedString(name)).append("\n");
    sb.append("    description: ").append(toIndentedString(description)).append("\n");
    sb.append("    creationTime: ").append(toIndentedString(creationTime)).append("\n");
    sb.append("    createdBy: ").append(toIndentedString(createdBy)).append("\n");
    sb.append("    owner: ").append(toIndentedString(owner)).append("\n");
    sb.append("    isPublic: ").append(toIndentedString(isPublic)).append("\n");
    sb.append("    createdIn: ").append(toIndentedString(createdIn)).append("\n");
    sb.append("    project: ").append(toIndentedString(project)).append("\n");
    sb.append("    accessLevel: ").append(toIndentedString(accessLevel)).append("\n");
    sb.append("    sharedThrough: ").append(toIndentedString(sharedThrough)).append("\n");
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
