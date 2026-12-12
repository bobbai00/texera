// Generated from the Texera API contract (api/) by openapi-generator. Do not edit.
package org.apache.texera.catalog.model;

import java.time.OffsetDateTime;
import java.util.ArrayList;
import java.util.Arrays;
import java.util.List;
import org.apache.texera.catalog.model.EnvironmentBuildStatus;
import org.apache.texera.catalog.model.EnvironmentHardware;

import java.util.Objects;
import com.fasterxml.jackson.annotation.JsonProperty;
import com.fasterxml.jackson.annotation.JsonCreator;
import com.fasterxml.jackson.annotation.JsonValue;
import com.fasterxml.jackson.annotation.JsonTypeName;

/**
 * A version built for one Python runtime, hardware and processor: what a computing unit fetches, once for each machine, and runs read-only.
 **/

@JsonTypeName("EnvironmentBuild")

public class EnvironmentBuild   {
  private Integer bid;
  private EnvironmentBuildStatus status;
  private EnvironmentHardware hardware;
  private String arch;
  private Boolean current;
  private String error;
  private String pythonFull;
  private List<String> packages = new ArrayList<>();
  private Long archiveBytes;
  private OffsetDateTime createdAt;
  private OffsetDateTime finishedAt;

  public EnvironmentBuild() {
  }

  @JsonCreator
  public EnvironmentBuild(
    @JsonProperty(required = true, value = "bid") Integer bid,
    @JsonProperty(required = true, value = "status") EnvironmentBuildStatus status,
    @JsonProperty(required = true, value = "hardware") EnvironmentHardware hardware,
    @JsonProperty(required = true, value = "arch") String arch,
    @JsonProperty(required = true, value = "current") Boolean current,
    @JsonProperty(required = true, value = "createdAt") OffsetDateTime createdAt
  ) {
    this.bid = bid;
    this.status = status;
    this.hardware = hardware;
    this.arch = arch;
    this.current = current;
    this.createdAt = createdAt;
  }

  /**
   * The id of the build.
   **/
  public EnvironmentBuild bid(Integer bid) {
    this.bid = bid;
    return this;
  }

  
  @JsonProperty(required = true, value = "bid")
  public Integer getBid() {
    return bid;
  }

  @JsonProperty(required = true, value = "bid")
  public void setBid(Integer bid) {
    this.bid = bid;
  }

  /**
   **/
  public EnvironmentBuild status(EnvironmentBuildStatus status) {
    this.status = status;
    return this;
  }

  
  @JsonProperty(required = true, value = "status")
  public EnvironmentBuildStatus getStatus() {
    return status;
  }

  @JsonProperty(required = true, value = "status")
  public void setStatus(EnvironmentBuildStatus status) {
    this.status = status;
  }

  /**
   **/
  public EnvironmentBuild hardware(EnvironmentHardware hardware) {
    this.hardware = hardware;
    return this;
  }

  
  @JsonProperty(required = true, value = "hardware")
  public EnvironmentHardware getHardware() {
    return hardware;
  }

  @JsonProperty(required = true, value = "hardware")
  public void setHardware(EnvironmentHardware hardware) {
    this.hardware = hardware;
  }

  /**
   * The processor it is built for: &#x60;x86_64&#x60; or &#x60;aarch64&#x60;.
   **/
  public EnvironmentBuild arch(String arch) {
    this.arch = arch;
    return this;
  }

  
  @JsonProperty(required = true, value = "arch")
  public String getArch() {
    return arch;
  }

  @JsonProperty(required = true, value = "arch")
  public void setArch(String arch) {
    this.arch = arch;
  }

  /**
   * Whether it is built for the Python runtime this Texera runs. A build for an earlier one is kept for the executions that ran in it.
   **/
  public EnvironmentBuild current(Boolean current) {
    this.current = current;
    return this;
  }

  
  @JsonProperty(required = true, value = "current")
  public Boolean getCurrent() {
    return current;
  }

  @JsonProperty(required = true, value = "current")
  public void setCurrent(Boolean current) {
    this.current = current;
  }

  /**
   * Why it failed, in the builder&#39;s words, for a build that failed.
   **/
  public EnvironmentBuild error(String error) {
    this.error = error;
    return this;
  }

  
  @JsonProperty("error")
  public String getError() {
    return error;
  }

  @JsonProperty("error")
  public void setError(String error) {
    this.error = error;
  }

  /**
   * The exact Python it runs, for a build that is ready: &#x60;3.12.11&#x60;.
   **/
  public EnvironmentBuild pythonFull(String pythonFull) {
    this.pythonFull = pythonFull;
    return this;
  }

  
  @JsonProperty("pythonFull")
  public String getPythonFull() {
    return pythonFull;
  }

  @JsonProperty("pythonFull")
  public void setPythonFull(String pythonFull) {
    this.pythonFull = pythonFull;
  }

  /**
   * Every package it runs with, exactly, those of the versions under it included, for a build that is ready: &#x60;nltk&#x3D;&#x3D;3.9.1&#x60;.
   **/
  public EnvironmentBuild packages(List<String> packages) {
    this.packages = packages;
    return this;
  }

  
  @JsonProperty("packages")
  public List<String> getPackages() {
    return packages;
  }

  @JsonProperty("packages")
  public void setPackages(List<String> packages) {
    this.packages = packages;
  }

  public EnvironmentBuild addPackagesItem(String packagesItem) {
    if (this.packages == null) {
      this.packages = new ArrayList<>();
    }

    this.packages.add(packagesItem);
    return this;
  }

  public EnvironmentBuild removePackagesItem(String packagesItem) {
    if (packagesItem != null && this.packages != null) {
      this.packages.remove(packagesItem);
    }

    return this;
  }
  /**
   * The size of its archive, in bytes, for a build that is ready.
   **/
  public EnvironmentBuild archiveBytes(Long archiveBytes) {
    this.archiveBytes = archiveBytes;
    return this;
  }

  
  @JsonProperty("archiveBytes")
  public Long getArchiveBytes() {
    return archiveBytes;
  }

  @JsonProperty("archiveBytes")
  public void setArchiveBytes(Long archiveBytes) {
    this.archiveBytes = archiveBytes;
  }

  /**
   * When it was asked for.
   **/
  public EnvironmentBuild createdAt(OffsetDateTime createdAt) {
    this.createdAt = createdAt;
    return this;
  }

  
  @JsonProperty(required = true, value = "createdAt")
  public OffsetDateTime getCreatedAt() {
    return createdAt;
  }

  @JsonProperty(required = true, value = "createdAt")
  public void setCreatedAt(OffsetDateTime createdAt) {
    this.createdAt = createdAt;
  }

  /**
   * When it was ready or failed.
   **/
  public EnvironmentBuild finishedAt(OffsetDateTime finishedAt) {
    this.finishedAt = finishedAt;
    return this;
  }

  
  @JsonProperty("finishedAt")
  public OffsetDateTime getFinishedAt() {
    return finishedAt;
  }

  @JsonProperty("finishedAt")
  public void setFinishedAt(OffsetDateTime finishedAt) {
    this.finishedAt = finishedAt;
  }


  @Override
  public boolean equals(Object o) {
    if (this == o) {
      return true;
    }
    if (o == null || getClass() != o.getClass()) {
      return false;
    }
    EnvironmentBuild environmentBuild = (EnvironmentBuild) o;
    return Objects.equals(this.bid, environmentBuild.bid) &&
        Objects.equals(this.status, environmentBuild.status) &&
        Objects.equals(this.hardware, environmentBuild.hardware) &&
        Objects.equals(this.arch, environmentBuild.arch) &&
        Objects.equals(this.current, environmentBuild.current) &&
        Objects.equals(this.error, environmentBuild.error) &&
        Objects.equals(this.pythonFull, environmentBuild.pythonFull) &&
        Objects.equals(this.packages, environmentBuild.packages) &&
        Objects.equals(this.archiveBytes, environmentBuild.archiveBytes) &&
        Objects.equals(this.createdAt, environmentBuild.createdAt) &&
        Objects.equals(this.finishedAt, environmentBuild.finishedAt);
  }

  @Override
  public int hashCode() {
    return Objects.hash(bid, status, hardware, arch, current, error, pythonFull, packages, archiveBytes, createdAt, finishedAt);
  }

  @Override
  public String toString() {
    StringBuilder sb = new StringBuilder();
    sb.append("class EnvironmentBuild {\n");
    
    sb.append("    bid: ").append(toIndentedString(bid)).append("\n");
    sb.append("    status: ").append(toIndentedString(status)).append("\n");
    sb.append("    hardware: ").append(toIndentedString(hardware)).append("\n");
    sb.append("    arch: ").append(toIndentedString(arch)).append("\n");
    sb.append("    current: ").append(toIndentedString(current)).append("\n");
    sb.append("    error: ").append(toIndentedString(error)).append("\n");
    sb.append("    pythonFull: ").append(toIndentedString(pythonFull)).append("\n");
    sb.append("    packages: ").append(toIndentedString(packages)).append("\n");
    sb.append("    archiveBytes: ").append(toIndentedString(archiveBytes)).append("\n");
    sb.append("    createdAt: ").append(toIndentedString(createdAt)).append("\n");
    sb.append("    finishedAt: ").append(toIndentedString(finishedAt)).append("\n");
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
