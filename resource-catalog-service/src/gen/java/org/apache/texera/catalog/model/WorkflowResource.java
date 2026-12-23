// Generated from the Texera API contract (api/) by openapi-generator. Do not edit.
package org.apache.texera.catalog.model;

import org.apache.texera.catalog.model.WorkflowResourceKind;

import java.util.Objects;
import com.fasterxml.jackson.annotation.JsonProperty;
import com.fasterxml.jackson.annotation.JsonCreator;
import com.fasterxml.jackson.annotation.JsonValue;
import com.fasterxml.jackson.annotation.JsonTypeName;

/**
 * A resource on a workflow, which operations read. The results the workflow makes are with the operations that make them.
 **/

@JsonTypeName("WorkflowResource")

public class WorkflowResource   {
  private String id;
  private WorkflowResourceKind kind;
  private Integer rid;
  private Integer vno;
  private String name;
  private String revision;

  public WorkflowResource() {
  }

  @JsonCreator
  public WorkflowResource(
    @JsonProperty(required = true, value = "id") String id,
    @JsonProperty(required = true, value = "kind") WorkflowResourceKind kind,
    @JsonProperty(required = true, value = "rid") Integer rid
  ) {
    this.id = id;
    this.kind = kind;
    this.rid = rid;
  }

  /**
   * Its id on the workflow.
   **/
  public WorkflowResource id(String id) {
    this.id = id;
    return this;
  }

  
  @JsonProperty(required = true, value = "id")
  public String getId() {
    return id;
  }

  @JsonProperty(required = true, value = "id")
  public void setId(String id) {
    this.id = id;
  }

  /**
   **/
  public WorkflowResource kind(WorkflowResourceKind kind) {
    this.kind = kind;
    return this;
  }

  
  @JsonProperty(required = true, value = "kind")
  public WorkflowResourceKind getKind() {
    return kind;
  }

  @JsonProperty(required = true, value = "kind")
  public void setKind(WorkflowResourceKind kind) {
    this.kind = kind;
  }

  /**
   * The rid of the dataset, the model, the result or the external resource.
   **/
  public WorkflowResource rid(Integer rid) {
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
   * Which version of it. An external resource has none.
   **/
  public WorkflowResource vno(Integer vno) {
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

  /**
   * An external resource&#39;s name.
   **/
  public WorkflowResource name(String name) {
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
   * The commit an external resource is read at.
   **/
  public WorkflowResource revision(String revision) {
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
    WorkflowResource workflowResource = (WorkflowResource) o;
    return Objects.equals(this.id, workflowResource.id) &&
        Objects.equals(this.kind, workflowResource.kind) &&
        Objects.equals(this.rid, workflowResource.rid) &&
        Objects.equals(this.vno, workflowResource.vno) &&
        Objects.equals(this.name, workflowResource.name) &&
        Objects.equals(this.revision, workflowResource.revision);
  }

  @Override
  public int hashCode() {
    return Objects.hash(id, kind, rid, vno, name, revision);
  }

  @Override
  public String toString() {
    StringBuilder sb = new StringBuilder();
    sb.append("class WorkflowResource {\n");
    
    sb.append("    id: ").append(toIndentedString(id)).append("\n");
    sb.append("    kind: ").append(toIndentedString(kind)).append("\n");
    sb.append("    rid: ").append(toIndentedString(rid)).append("\n");
    sb.append("    vno: ").append(toIndentedString(vno)).append("\n");
    sb.append("    name: ").append(toIndentedString(name)).append("\n");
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
