// Generated from the Texera API contract (api/) by openapi-generator. Do not edit.
package org.apache.texera.catalog.model;

import java.util.ArrayList;
import java.util.Arrays;
import java.util.List;
import org.apache.texera.catalog.model.AccessEntry;
import org.apache.texera.catalog.model.ResourceRef;
import org.apache.texera.catalog.model.UserRef;

import java.util.Objects;
import com.fasterxml.jackson.annotation.JsonProperty;
import com.fasterxml.jackson.annotation.JsonCreator;
import com.fasterxml.jackson.annotation.JsonValue;
import com.fasterxml.jackson.annotation.JsonTypeName;

/**
 * Who may reach a resource: its owner, everyone if it is public, and the users it is shared with.
 **/

@JsonTypeName("AccessList")

public class AccessList   {
  private UserRef owner;
  private Boolean isPublic;
  private List<AccessEntry> entries = new ArrayList<>();
  private List<ResourceRef> follows = new ArrayList<>();
  private ResourceRef through;
  private ResourceRef project;

  public AccessList() {
  }

  @JsonCreator
  public AccessList(
    @JsonProperty(required = true, value = "owner") UserRef owner,
    @JsonProperty(required = true, value = "isPublic") Boolean isPublic,
    @JsonProperty(required = true, value = "entries") List<AccessEntry> entries
  ) {
    this.owner = owner;
    this.isPublic = isPublic;
    this.entries = entries;
  }

  /**
   **/
  public AccessList owner(UserRef owner) {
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
  public AccessList isPublic(Boolean isPublic) {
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
   * The users the resource is shared with.
   **/
  public AccessList entries(List<AccessEntry> entries) {
    this.entries = entries;
    return this;
  }

  
  @JsonProperty(required = true, value = "entries")
  public List<AccessEntry> getEntries() {
    return entries;
  }

  @JsonProperty(required = true, value = "entries")
  public void setEntries(List<AccessEntry> entries) {
    this.entries = entries;
  }

  public AccessList addEntriesItem(AccessEntry entriesItem) {
    if (this.entries == null) {
      this.entries = new ArrayList<>();
    }

    this.entries.add(entriesItem);
    return this;
  }

  public AccessList removeEntriesItem(AccessEntry entriesItem) {
    if (entriesItem != null && this.entries != null) {
      this.entries.remove(entriesItem);
    }

    return this;
  }
  /**
   * For a conversation: the resources it made, which are shared with everyone the conversation is shared with.
   **/
  public AccessList follows(List<ResourceRef> follows) {
    this.follows = follows;
    return this;
  }

  
  @JsonProperty("follows")
  public List<ResourceRef> getFollows() {
    return follows;
  }

  @JsonProperty("follows")
  public void setFollows(List<ResourceRef> follows) {
    this.follows = follows;
  }

  public AccessList addFollowsItem(ResourceRef followsItem) {
    if (this.follows == null) {
      this.follows = new ArrayList<>();
    }

    this.follows.add(followsItem);
    return this;
  }

  public AccessList removeFollowsItem(ResourceRef followsItem) {
    if (followsItem != null && this.follows != null) {
      this.follows.remove(followsItem);
    }

    return this;
  }
  /**
   * For a resource made in a conversation: that conversation, whose people reach the resource too.
   **/
  public AccessList through(ResourceRef through) {
    this.through = through;
    return this;
  }

  
  @JsonProperty("through")
  public ResourceRef getThrough() {
    return through;
  }

  @JsonProperty("through")
  public void setThrough(ResourceRef through) {
    this.through = through;
  }

  /**
   * For a resource in a project: that project, whose people reach the resource too.
   **/
  public AccessList project(ResourceRef project) {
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


  @Override
  public boolean equals(Object o) {
    if (this == o) {
      return true;
    }
    if (o == null || getClass() != o.getClass()) {
      return false;
    }
    AccessList accessList = (AccessList) o;
    return Objects.equals(this.owner, accessList.owner) &&
        Objects.equals(this.isPublic, accessList.isPublic) &&
        Objects.equals(this.entries, accessList.entries) &&
        Objects.equals(this.follows, accessList.follows) &&
        Objects.equals(this.through, accessList.through) &&
        Objects.equals(this.project, accessList.project);
  }

  @Override
  public int hashCode() {
    return Objects.hash(owner, isPublic, entries, follows, through, project);
  }

  @Override
  public String toString() {
    StringBuilder sb = new StringBuilder();
    sb.append("class AccessList {\n");
    
    sb.append("    owner: ").append(toIndentedString(owner)).append("\n");
    sb.append("    isPublic: ").append(toIndentedString(isPublic)).append("\n");
    sb.append("    entries: ").append(toIndentedString(entries)).append("\n");
    sb.append("    follows: ").append(toIndentedString(follows)).append("\n");
    sb.append("    through: ").append(toIndentedString(through)).append("\n");
    sb.append("    project: ").append(toIndentedString(project)).append("\n");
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
