// Generated from the Texera API contract (api/) by openapi-generator. Do not edit.
package org.apache.texera.catalog.model;

import java.util.ArrayList;
import java.util.Arrays;
import java.util.List;
import org.apache.texera.catalog.model.EnvironmentBase;

import java.util.Objects;
import com.fasterxml.jackson.annotation.JsonProperty;
import com.fasterxml.jackson.annotation.JsonCreator;
import com.fasterxml.jackson.annotation.JsonValue;
import com.fasterxml.jackson.annotation.JsonTypeName;

/**
 * A new version of an environment. What is left out is what its newest version has, except the base, which moves to the newest version of the same environment.
 **/

@JsonTypeName("CreateEnvironmentVersion")

public class CreateEnvironmentVersion   {
  private EnvironmentBase base;
  private List<String> requirements;
  private Boolean gpu;
  private String python;

  public CreateEnvironmentVersion() {
  }

  /**
   * What it is based on. Left out, the newest version of the environment the newest version is based on.
   **/
  public CreateEnvironmentVersion base(EnvironmentBase base) {
    this.base = base;
    return this;
  }

  
  @JsonProperty("base")
  public EnvironmentBase getBase() {
    return base;
  }

  @JsonProperty("base")
  public void setBase(EnvironmentBase base) {
    this.base = base;
  }

  /**
   * What it adds, one requirement each, as pip reads them. Left out or null, what the newest version adds; empty, nothing.
   **/
  public CreateEnvironmentVersion requirements(List<String> requirements) {
    this.requirements = requirements;
    return this;
  }

  
  @JsonProperty("requirements")
  public List<String> getRequirements() {
    return requirements;
  }

  @JsonProperty("requirements")
  public void setRequirements(List<String> requirements) {
    this.requirements = requirements;
  }

  public CreateEnvironmentVersion addRequirementsItem(String requirementsItem) {
    if (this.requirements == null) {
      this.requirements = new ArrayList<>();
    }

    this.requirements.add(requirementsItem);
    return this;
  }

  public CreateEnvironmentVersion removeRequirementsItem(String requirementsItem) {
    if (requirementsItem != null && this.requirements != null) {
      this.requirements.remove(requirementsItem);
    }

    return this;
  }
  /**
   * Whether to build it for GPUs as well as for CPUs. Left out, as the newest version is.
   **/
  public CreateEnvironmentVersion gpu(Boolean gpu) {
    this.gpu = gpu;
    return this;
  }

  
  @JsonProperty("gpu")
  public Boolean getGpu() {
    return gpu;
  }

  @JsonProperty("gpu")
  public void setGpu(Boolean gpu) {
    this.gpu = gpu;
  }

  /**
   * For a version of Default only: the Python it brings, as uv names it (&#x60;3.12&#x60;). Left out, the newest version&#39;s.
   **/
  public CreateEnvironmentVersion python(String python) {
    this.python = python;
    return this;
  }

  
  @JsonProperty("python")
  public String getPython() {
    return python;
  }

  @JsonProperty("python")
  public void setPython(String python) {
    this.python = python;
  }


  @Override
  public boolean equals(Object o) {
    if (this == o) {
      return true;
    }
    if (o == null || getClass() != o.getClass()) {
      return false;
    }
    CreateEnvironmentVersion createEnvironmentVersion = (CreateEnvironmentVersion) o;
    return Objects.equals(this.base, createEnvironmentVersion.base) &&
        Objects.equals(this.requirements, createEnvironmentVersion.requirements) &&
        Objects.equals(this.gpu, createEnvironmentVersion.gpu) &&
        Objects.equals(this.python, createEnvironmentVersion.python);
  }

  @Override
  public int hashCode() {
    return Objects.hash(base, requirements, gpu, python);
  }

  @Override
  public String toString() {
    StringBuilder sb = new StringBuilder();
    sb.append("class CreateEnvironmentVersion {\n");
    
    sb.append("    base: ").append(toIndentedString(base)).append("\n");
    sb.append("    requirements: ").append(toIndentedString(requirements)).append("\n");
    sb.append("    gpu: ").append(toIndentedString(gpu)).append("\n");
    sb.append("    python: ").append(toIndentedString(python)).append("\n");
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
