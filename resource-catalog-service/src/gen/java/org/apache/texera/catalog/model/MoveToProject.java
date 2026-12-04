// Generated from the Texera API contract (api/) by openapi-generator. Do not edit.
package org.apache.texera.catalog.model;


import java.util.Objects;
import com.fasterxml.jackson.annotation.JsonProperty;
import com.fasterxml.jackson.annotation.JsonCreator;
import com.fasterxml.jackson.annotation.JsonValue;
import com.fasterxml.jackson.annotation.JsonTypeName;

/**
 * The project to put a resource into.
 **/

@JsonTypeName("MoveToProject")

public class MoveToProject   {
  private Integer project;

  public MoveToProject() {
  }

  @JsonCreator
  public MoveToProject(
    @JsonProperty(required = true, value = "project") Integer project
  ) {
    this.project = project;
  }

  /**
   * The rid of the project.
   **/
  public MoveToProject project(Integer project) {
    this.project = project;
    return this;
  }

  
  @JsonProperty(required = true, value = "project")
  public Integer getProject() {
    return project;
  }

  @JsonProperty(required = true, value = "project")
  public void setProject(Integer project) {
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
    MoveToProject moveToProject = (MoveToProject) o;
    return Objects.equals(this.project, moveToProject.project);
  }

  @Override
  public int hashCode() {
    return Objects.hash(project);
  }

  @Override
  public String toString() {
    StringBuilder sb = new StringBuilder();
    sb.append("class MoveToProject {\n");
    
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
