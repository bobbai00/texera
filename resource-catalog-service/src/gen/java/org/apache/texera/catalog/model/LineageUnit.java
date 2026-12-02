// Generated from the Texera API contract (api/) by openapi-generator. Do not edit.
package org.apache.texera.catalog.model;


import java.util.Objects;
import com.fasterxml.jackson.annotation.JsonProperty;
import com.fasterxml.jackson.annotation.JsonCreator;
import com.fasterxml.jackson.annotation.JsonValue;
import com.fasterxml.jackson.annotation.JsonTypeName;

/**
 * The computing unit an execution executed on, with its size as the unit was made.
 **/

@JsonTypeName("LineageUnit")

public class LineageUnit   {
  private Integer cuid;
  private String name;
  private String cpu;
  private String memory;
  private Integer gpu;

  public LineageUnit() {
  }

  @JsonCreator
  public LineageUnit(
    @JsonProperty(required = true, value = "cuid") Integer cuid,
    @JsonProperty(required = true, value = "name") String name
  ) {
    this.cuid = cuid;
    this.name = name;
  }

  /**
   **/
  public LineageUnit cuid(Integer cuid) {
    this.cuid = cuid;
    return this;
  }

  
  @JsonProperty(required = true, value = "cuid")
  public Integer getCuid() {
    return cuid;
  }

  @JsonProperty(required = true, value = "cuid")
  public void setCuid(Integer cuid) {
    this.cuid = cuid;
  }

  /**
   **/
  public LineageUnit name(String name) {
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
   * The CPU of its main node, as Kubernetes counts it, such as &#x60;2&#x60;.
   **/
  public LineageUnit cpu(String cpu) {
    this.cpu = cpu;
    return this;
  }

  
  @JsonProperty("cpu")
  public String getCpu() {
    return cpu;
  }

  @JsonProperty("cpu")
  public void setCpu(String cpu) {
    this.cpu = cpu;
  }

  /**
   * The memory of its main node, as Kubernetes counts it, such as &#x60;2Gi&#x60;.
   **/
  public LineageUnit memory(String memory) {
    this.memory = memory;
    return this;
  }

  
  @JsonProperty("memory")
  public String getMemory() {
    return memory;
  }

  @JsonProperty("memory")
  public void setMemory(String memory) {
    this.memory = memory;
  }

  /**
   * The GPUs of its main node.
   **/
  public LineageUnit gpu(Integer gpu) {
    this.gpu = gpu;
    return this;
  }

  
  @JsonProperty("gpu")
  public Integer getGpu() {
    return gpu;
  }

  @JsonProperty("gpu")
  public void setGpu(Integer gpu) {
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
    LineageUnit lineageUnit = (LineageUnit) o;
    return Objects.equals(this.cuid, lineageUnit.cuid) &&
        Objects.equals(this.name, lineageUnit.name) &&
        Objects.equals(this.cpu, lineageUnit.cpu) &&
        Objects.equals(this.memory, lineageUnit.memory) &&
        Objects.equals(this.gpu, lineageUnit.gpu);
  }

  @Override
  public int hashCode() {
    return Objects.hash(cuid, name, cpu, memory, gpu);
  }

  @Override
  public String toString() {
    StringBuilder sb = new StringBuilder();
    sb.append("class LineageUnit {\n");
    
    sb.append("    cuid: ").append(toIndentedString(cuid)).append("\n");
    sb.append("    name: ").append(toIndentedString(name)).append("\n");
    sb.append("    cpu: ").append(toIndentedString(cpu)).append("\n");
    sb.append("    memory: ").append(toIndentedString(memory)).append("\n");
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
