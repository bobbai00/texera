// Generated from the Texera API contract (api/) by openapi-generator. Do not edit.
package org.apache.texera.catalog.model;


import java.util.Objects;
import com.fasterxml.jackson.annotation.JsonProperty;
import com.fasterxml.jackson.annotation.JsonCreator;
import com.fasterxml.jackson.annotation.JsonValue;
import com.fasterxml.jackson.annotation.JsonTypeName;

/**
 * What the Python of an operation ran in: a version of an environment, and the build made of it.
 **/

@JsonTypeName("ExecutionEnvironment")

public class ExecutionEnvironment   {
  private Integer environment;
  private String name;
  private Integer vno;
  private String python;
  private Boolean gpu;

  public ExecutionEnvironment() {
  }

  @JsonCreator
  public ExecutionEnvironment(
    @JsonProperty(required = true, value = "name") String name,
    @JsonProperty(required = true, value = "vno") Integer vno
  ) {
    this.name = name;
    this.vno = vno;
  }

  /**
   * The environment, while it is there.
   **/
  public ExecutionEnvironment environment(Integer environment) {
    this.environment = environment;
    return this;
  }

  
  @JsonProperty("environment")
  public Integer getEnvironment() {
    return environment;
  }

  @JsonProperty("environment")
  public void setEnvironment(Integer environment) {
    this.environment = environment;
  }

  /**
   * What the environment was called when the execution was created.
   **/
  public ExecutionEnvironment name(String name) {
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
   * The number of a version within its resource, starting at 1.
   **/
  public ExecutionEnvironment vno(Integer vno) {
    this.vno = vno;
    return this;
  }

  
  @JsonProperty(required = true, value = "vno")
  public Integer getVno() {
    return vno;
  }

  @JsonProperty(required = true, value = "vno")
  public void setVno(Integer vno) {
    this.vno = vno;
  }

  /**
   * The Python the build runs, such as 3.12.11, while the build is kept.
   **/
  public ExecutionEnvironment python(String python) {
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

  /**
   * Whether the build was made for GPUs, while it is kept.
   **/
  public ExecutionEnvironment gpu(Boolean gpu) {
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
    ExecutionEnvironment executionEnvironment = (ExecutionEnvironment) o;
    return Objects.equals(this.environment, executionEnvironment.environment) &&
        Objects.equals(this.name, executionEnvironment.name) &&
        Objects.equals(this.vno, executionEnvironment.vno) &&
        Objects.equals(this.python, executionEnvironment.python) &&
        Objects.equals(this.gpu, executionEnvironment.gpu);
  }

  @Override
  public int hashCode() {
    return Objects.hash(environment, name, vno, python, gpu);
  }

  @Override
  public String toString() {
    StringBuilder sb = new StringBuilder();
    sb.append("class ExecutionEnvironment {\n");
    
    sb.append("    environment: ").append(toIndentedString(environment)).append("\n");
    sb.append("    name: ").append(toIndentedString(name)).append("\n");
    sb.append("    vno: ").append(toIndentedString(vno)).append("\n");
    sb.append("    python: ").append(toIndentedString(python)).append("\n");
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
