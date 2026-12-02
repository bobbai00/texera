// Generated from the Texera API contract (api/) by openapi-generator. Do not edit.
package org.apache.texera.catalog.model;

import java.util.ArrayList;
import java.util.Arrays;
import java.util.List;
import org.apache.texera.catalog.model.LineageVersion;
import org.apache.texera.catalog.model.ResourceKind;

import java.util.Objects;
import com.fasterxml.jackson.annotation.JsonProperty;
import com.fasterxml.jackson.annotation.JsonCreator;
import com.fasterxml.jackson.annotation.JsonValue;
import com.fasterxml.jackson.annotation.JsonTypeName;

/**
 * A resource on a lineage graph, with the versions of it that took part, the newest first.
 **/

@JsonTypeName("LineageResource")

public class LineageResource   {
  private Integer rid;
  private ResourceKind kind;
  private String name;
  private Boolean readable;
  private List<LineageVersion> versions = new ArrayList<>();
  private String revision;

  public LineageResource() {
  }

  @JsonCreator
  public LineageResource(
    @JsonProperty(required = true, value = "rid") Integer rid,
    @JsonProperty(required = true, value = "kind") ResourceKind kind,
    @JsonProperty(required = true, value = "readable") Boolean readable,
    @JsonProperty(required = true, value = "versions") List<LineageVersion> versions
  ) {
    this.rid = rid;
    this.kind = kind;
    this.readable = readable;
    this.versions = versions;
  }

  /**
   * The id of a resource. One sequence numbers the resources of every kind, so a rid names one resource whatever its kind.
   **/
  public LineageResource rid(Integer rid) {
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
  public LineageResource kind(ResourceKind kind) {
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
   * Its name. Absent for a resource the caller may not read, which stands unnamed where a version the caller may read names it.
   **/
  public LineageResource name(String name) {
    this.name = name;
    return this;
  }

  
  @JsonProperty("name")
  public String getName() {
    return name;
  }

  @JsonProperty("name")
  public void setName(String name) {
    this.name = name;
  }

  /**
   * Whether the caller may read it.
   **/
  public LineageResource readable(Boolean readable) {
    this.readable = readable;
    return this;
  }

  
  @JsonProperty(required = true, value = "readable")
  public Boolean getReadable() {
    return readable;
  }

  @JsonProperty(required = true, value = "readable")
  public void setReadable(Boolean readable) {
    this.readable = readable;
  }

  /**
   * The versions of it that took part, the newest first. None for a resource without versions, such as a repository, which is pinned at its revision.
   **/
  public LineageResource versions(List<LineageVersion> versions) {
    this.versions = versions;
    return this;
  }

  
  @JsonProperty(required = true, value = "versions")
  public List<LineageVersion> getVersions() {
    return versions;
  }

  @JsonProperty(required = true, value = "versions")
  public void setVersions(List<LineageVersion> versions) {
    this.versions = versions;
  }

  public LineageResource addVersionsItem(LineageVersion versionsItem) {
    if (this.versions == null) {
      this.versions = new ArrayList<>();
    }

    this.versions.add(versionsItem);
    return this;
  }

  public LineageResource removeVersionsItem(LineageVersion versionsItem) {
    if (versionsItem != null && this.versions != null) {
      this.versions.remove(versionsItem);
    }

    return this;
  }
  /**
   * For a repository: the revision it is pinned at.
   **/
  public LineageResource revision(String revision) {
    this.revision = revision;
    return this;
  }

  
  @JsonProperty("revision")
  public String getRevision() {
    return revision;
  }

  @JsonProperty("revision")
  public void setRevision(String revision) {
    this.revision = revision;
  }


  @Override
  public boolean equals(Object o) {
    if (this == o) {
      return true;
    }
    if (o == null || getClass() != o.getClass()) {
      return false;
    }
    LineageResource lineageResource = (LineageResource) o;
    return Objects.equals(this.rid, lineageResource.rid) &&
        Objects.equals(this.kind, lineageResource.kind) &&
        Objects.equals(this.name, lineageResource.name) &&
        Objects.equals(this.readable, lineageResource.readable) &&
        Objects.equals(this.versions, lineageResource.versions) &&
        Objects.equals(this.revision, lineageResource.revision);
  }

  @Override
  public int hashCode() {
    return Objects.hash(rid, kind, name, readable, versions, revision);
  }

  @Override
  public String toString() {
    StringBuilder sb = new StringBuilder();
    sb.append("class LineageResource {\n");
    
    sb.append("    rid: ").append(toIndentedString(rid)).append("\n");
    sb.append("    kind: ").append(toIndentedString(kind)).append("\n");
    sb.append("    name: ").append(toIndentedString(name)).append("\n");
    sb.append("    readable: ").append(toIndentedString(readable)).append("\n");
    sb.append("    versions: ").append(toIndentedString(versions)).append("\n");
    sb.append("    revision: ").append(toIndentedString(revision)).append("\n");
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
