// Generated from the Texera API contract (api/) by openapi-generator. Do not edit.
package org.apache.texera.catalog.model;

import java.time.OffsetDateTime;
import java.util.ArrayList;
import java.util.Arrays;
import java.util.List;
import org.apache.texera.catalog.model.EnvironmentBuild;
import org.apache.texera.catalog.model.EnvironmentVersionRef;
import org.apache.texera.catalog.model.UserRef;

import java.util.Objects;
import com.fasterxml.jackson.annotation.JsonProperty;
import com.fasterxml.jackson.annotation.JsonCreator;
import com.fasterxml.jackson.annotation.JsonValue;
import com.fasterxml.jackson.annotation.JsonTypeName;

/**
 * A version of an environment: what it adds to the version it is based on. It never changes: a change is a new version.
 **/

@JsonTypeName("EnvironmentVersion")

public class EnvironmentVersion   {
  private Integer rid;
  private Integer vno;
  private OffsetDateTime creationTime;
  private UserRef createdBy;
  private EnvironmentVersionRef base;
  private String python;
  private List<String> requirements = new ArrayList<>();
  private Boolean gpu;
  private List<EnvironmentBuild> builds = new ArrayList<>();

  public EnvironmentVersion() {
  }

  @JsonCreator
  public EnvironmentVersion(
    @JsonProperty(required = true, value = "rid") Integer rid,
    @JsonProperty(required = true, value = "vno") Integer vno,
    @JsonProperty(required = true, value = "creationTime") OffsetDateTime creationTime,
    @JsonProperty(required = true, value = "python") String python,
    @JsonProperty(required = true, value = "requirements") List<String> requirements,
    @JsonProperty(required = true, value = "gpu") Boolean gpu,
    @JsonProperty(required = true, value = "builds") List<EnvironmentBuild> builds
  ) {
    this.rid = rid;
    this.vno = vno;
    this.creationTime = creationTime;
    this.python = python;
    this.requirements = requirements;
    this.gpu = gpu;
    this.builds = builds;
  }

  /**
   * The rid of the environment.
   **/
  public EnvironmentVersion rid(Integer rid) {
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
   * The number of a version within its resource, starting at 1.
   **/
  public EnvironmentVersion vno(Integer vno) {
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
   * When the version was made.
   **/
  public EnvironmentVersion creationTime(OffsetDateTime creationTime) {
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
   * Who made the version, where that is recorded.
   **/
  public EnvironmentVersion createdBy(UserRef createdBy) {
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
   * The version this one is based on, whose packages come with it, and an operator that needs it runs in this one too. Absent for a version of Default, which is based on none.
   **/
  public EnvironmentVersion base(EnvironmentVersionRef base) {
    this.base = base;
    return this;
  }

  
  @JsonProperty("base")
  public EnvironmentVersionRef getBase() {
    return base;
  }

  @JsonProperty("base")
  public void setBase(EnvironmentVersionRef base) {
    this.base = base;
  }

  /**
   * The Python it runs, as uv names it: the one a version of Default brings, which every version based on it runs.
   **/
  public EnvironmentVersion python(String python) {
    this.python = python;
    return this;
  }

  
  @JsonProperty(required = true, value = "python")
  public String getPython() {
    return python;
  }

  @JsonProperty(required = true, value = "python")
  public void setPython(String python) {
    this.python = python;
  }

  /**
   * What the version adds, one requirement each, as pip reads them: &#x60;nltk&#x3D;&#x3D;3.9.1&#x60;.
   **/
  public EnvironmentVersion requirements(List<String> requirements) {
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

  public EnvironmentVersion addRequirementsItem(String requirementsItem) {
    if (this.requirements == null) {
      this.requirements = new ArrayList<>();
    }

    this.requirements.add(requirementsItem);
    return this;
  }

  public EnvironmentVersion removeRequirementsItem(String requirementsItem) {
    if (requirementsItem != null && this.requirements != null) {
      this.requirements.remove(requirementsItem);
    }

    return this;
  }
  /**
   * Whether it is built for GPUs as well as for CPUs.
   **/
  public EnvironmentVersion gpu(Boolean gpu) {
    this.gpu = gpu;
    return this;
  }

  
  @JsonProperty(required = true, value = "gpu")
  public Boolean getGpu() {
    return gpu;
  }

  @JsonProperty(required = true, value = "gpu")
  public void setGpu(Boolean gpu) {
    this.gpu = gpu;
  }

  /**
   * Its builds, for each Python runtime, hardware and processor it was built for, the current runtime&#39;s first.
   **/
  public EnvironmentVersion builds(List<EnvironmentBuild> builds) {
    this.builds = builds;
    return this;
  }

  
  @JsonProperty(required = true, value = "builds")
  public List<EnvironmentBuild> getBuilds() {
    return builds;
  }

  @JsonProperty(required = true, value = "builds")
  public void setBuilds(List<EnvironmentBuild> builds) {
    this.builds = builds;
  }

  public EnvironmentVersion addBuildsItem(EnvironmentBuild buildsItem) {
    if (this.builds == null) {
      this.builds = new ArrayList<>();
    }

    this.builds.add(buildsItem);
    return this;
  }

  public EnvironmentVersion removeBuildsItem(EnvironmentBuild buildsItem) {
    if (buildsItem != null && this.builds != null) {
      this.builds.remove(buildsItem);
    }

    return this;
  }

  @Override
  public boolean equals(Object o) {
    if (this == o) {
      return true;
    }
    if (o == null || getClass() != o.getClass()) {
      return false;
    }
    EnvironmentVersion environmentVersion = (EnvironmentVersion) o;
    return Objects.equals(this.rid, environmentVersion.rid) &&
        Objects.equals(this.vno, environmentVersion.vno) &&
        Objects.equals(this.creationTime, environmentVersion.creationTime) &&
        Objects.equals(this.createdBy, environmentVersion.createdBy) &&
        Objects.equals(this.base, environmentVersion.base) &&
        Objects.equals(this.python, environmentVersion.python) &&
        Objects.equals(this.requirements, environmentVersion.requirements) &&
        Objects.equals(this.gpu, environmentVersion.gpu) &&
        Objects.equals(this.builds, environmentVersion.builds);
  }

  @Override
  public int hashCode() {
    return Objects.hash(rid, vno, creationTime, createdBy, base, python, requirements, gpu, builds);
  }

  @Override
  public String toString() {
    StringBuilder sb = new StringBuilder();
    sb.append("class EnvironmentVersion {\n");
    
    sb.append("    rid: ").append(toIndentedString(rid)).append("\n");
    sb.append("    vno: ").append(toIndentedString(vno)).append("\n");
    sb.append("    creationTime: ").append(toIndentedString(creationTime)).append("\n");
    sb.append("    createdBy: ").append(toIndentedString(createdBy)).append("\n");
    sb.append("    base: ").append(toIndentedString(base)).append("\n");
    sb.append("    python: ").append(toIndentedString(python)).append("\n");
    sb.append("    requirements: ").append(toIndentedString(requirements)).append("\n");
    sb.append("    gpu: ").append(toIndentedString(gpu)).append("\n");
    sb.append("    builds: ").append(toIndentedString(builds)).append("\n");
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
