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
 * An environment to make, with its first version.
 **/

@JsonTypeName("CreateEnvironment")

public class CreateEnvironment   {
  private String name;
  private String description;
  private EnvironmentBase base;
  private List<String> requirements = new ArrayList<>();
  private Boolean gpu;

  public CreateEnvironment() {
  }

  @JsonCreator
  public CreateEnvironment(
    @JsonProperty(required = true, value = "name") String name,
    @JsonProperty(required = true, value = "requirements") List<String> requirements
  ) {
    this.name = name;
    this.requirements = requirements;
  }

  /**
   * Its name, which no other environment of the caller&#39;s has.
   **/
  public CreateEnvironment name(String name) {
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
  public CreateEnvironment description(String description) {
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
   * What it is based on. Left out, the newest version of Default.
   **/
  public CreateEnvironment base(EnvironmentBase base) {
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
   * What it adds, one requirement each, as pip reads them: &#x60;nltk&#x3D;&#x3D;3.9.1&#x60;. At most 200.
   **/
  public CreateEnvironment requirements(List<String> requirements) {
    this.requirements = requirements;
    return this;
  }

  
  @JsonProperty(required = true, value = "requirements")
  public List<String> getRequirements() {
    return requirements;
  }

  @JsonProperty(required = true, value = "requirements")
  public void setRequirements(List<String> requirements) {
    this.requirements = requirements;
  }

  public CreateEnvironment addRequirementsItem(String requirementsItem) {
    if (this.requirements == null) {
      this.requirements = new ArrayList<>();
    }

    this.requirements.add(requirementsItem);
    return this;
  }

  public CreateEnvironment removeRequirementsItem(String requirementsItem) {
    if (requirementsItem != null && this.requirements != null) {
      this.requirements.remove(requirementsItem);
    }

    return this;
  }
  /**
   * Whether to build it for GPUs as well as for CPUs. Left out, CPUs only.
   **/
  public CreateEnvironment gpu(Boolean gpu) {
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


  @Override
  public boolean equals(Object o) {
    if (this == o) {
      return true;
    }
    if (o == null || getClass() != o.getClass()) {
      return false;
    }
    CreateEnvironment createEnvironment = (CreateEnvironment) o;
    return Objects.equals(this.name, createEnvironment.name) &&
        Objects.equals(this.description, createEnvironment.description) &&
        Objects.equals(this.base, createEnvironment.base) &&
        Objects.equals(this.requirements, createEnvironment.requirements) &&
        Objects.equals(this.gpu, createEnvironment.gpu);
  }

  @Override
  public int hashCode() {
    return Objects.hash(name, description, base, requirements, gpu);
  }

  @Override
  public String toString() {
    StringBuilder sb = new StringBuilder();
    sb.append("class CreateEnvironment {\n");
    
    sb.append("    name: ").append(toIndentedString(name)).append("\n");
    sb.append("    description: ").append(toIndentedString(description)).append("\n");
    sb.append("    base: ").append(toIndentedString(base)).append("\n");
    sb.append("    requirements: ").append(toIndentedString(requirements)).append("\n");
    sb.append("    gpu: ").append(toIndentedString(gpu)).append("\n");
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
