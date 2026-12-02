// Generated from the Texera API contract (api/) by openapi-generator. Do not edit.
package org.apache.texera.catalog.model;

import java.util.ArrayList;
import java.util.Arrays;
import java.util.List;
import org.apache.texera.catalog.model.LineageEdge;
import org.apache.texera.catalog.model.LineageExecution;
import org.apache.texera.catalog.model.LineageResource;
import org.apache.texera.catalog.model.LineageResult;

import java.util.Objects;
import com.fasterxml.jackson.annotation.JsonProperty;
import com.fasterxml.jackson.annotation.JsonCreator;
import com.fasterxml.jackson.annotation.JsonValue;
import com.fasterxml.jackson.annotation.JsonTypeName;

/**
 * The lineage of a resource: what it came from and what came of it, version by version.
 **/

@JsonTypeName("Lineage")

public class Lineage   {
  private Integer rid;
  private List<LineageResource> resources = new ArrayList<>();
  private List<LineageExecution> executions = new ArrayList<>();
  private List<LineageResult> results = new ArrayList<>();
  private List<LineageEdge> edges = new ArrayList<>();

  public Lineage() {
  }

  @JsonCreator
  public Lineage(
    @JsonProperty(required = true, value = "rid") Integer rid,
    @JsonProperty(required = true, value = "resources") List<LineageResource> resources,
    @JsonProperty(required = true, value = "executions") List<LineageExecution> executions,
    @JsonProperty(required = true, value = "results") List<LineageResult> results,
    @JsonProperty(required = true, value = "edges") List<LineageEdge> edges
  ) {
    this.rid = rid;
    this.resources = resources;
    this.executions = executions;
    this.results = results;
    this.edges = edges;
  }

  /**
   * The resource whose lineage it is.
   **/
  public Lineage rid(Integer rid) {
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
  public Lineage resources(List<LineageResource> resources) {
    this.resources = resources;
    return this;
  }

  
  @JsonProperty(required = true, value = "resources")
  public List<LineageResource> getResources() {
    return resources;
  }

  @JsonProperty(required = true, value = "resources")
  public void setResources(List<LineageResource> resources) {
    this.resources = resources;
  }

  public Lineage addResourcesItem(LineageResource resourcesItem) {
    if (this.resources == null) {
      this.resources = new ArrayList<>();
    }

    this.resources.add(resourcesItem);
    return this;
  }

  public Lineage removeResourcesItem(LineageResource resourcesItem) {
    if (resourcesItem != null && this.resources != null) {
      this.resources.remove(resourcesItem);
    }

    return this;
  }
  /**
   * The newest first, at most three of each workflow version.
   **/
  public Lineage executions(List<LineageExecution> executions) {
    this.executions = executions;
    return this;
  }

  
  @JsonProperty(required = true, value = "executions")
  public List<LineageExecution> getExecutions() {
    return executions;
  }

  @JsonProperty(required = true, value = "executions")
  public void setExecutions(List<LineageExecution> executions) {
    this.executions = executions;
  }

  public Lineage addExecutionsItem(LineageExecution executionsItem) {
    if (this.executions == null) {
      this.executions = new ArrayList<>();
    }

    this.executions.add(executionsItem);
    return this;
  }

  public Lineage removeExecutionsItem(LineageExecution executionsItem) {
    if (executionsItem != null && this.executions != null) {
      this.executions.remove(executionsItem);
    }

    return this;
  }
  /**
   **/
  public Lineage results(List<LineageResult> results) {
    this.results = results;
    return this;
  }

  
  @JsonProperty(required = true, value = "results")
  public List<LineageResult> getResults() {
    return results;
  }

  @JsonProperty(required = true, value = "results")
  public void setResults(List<LineageResult> results) {
    this.results = results;
  }

  public Lineage addResultsItem(LineageResult resultsItem) {
    if (this.results == null) {
      this.results = new ArrayList<>();
    }

    this.results.add(resultsItem);
    return this;
  }

  public Lineage removeResultsItem(LineageResult resultsItem) {
    if (resultsItem != null && this.results != null) {
      this.results.remove(resultsItem);
    }

    return this;
  }
  /**
   **/
  public Lineage edges(List<LineageEdge> edges) {
    this.edges = edges;
    return this;
  }

  
  @JsonProperty(required = true, value = "edges")
  public List<LineageEdge> getEdges() {
    return edges;
  }

  @JsonProperty(required = true, value = "edges")
  public void setEdges(List<LineageEdge> edges) {
    this.edges = edges;
  }

  public Lineage addEdgesItem(LineageEdge edgesItem) {
    if (this.edges == null) {
      this.edges = new ArrayList<>();
    }

    this.edges.add(edgesItem);
    return this;
  }

  public Lineage removeEdgesItem(LineageEdge edgesItem) {
    if (edgesItem != null && this.edges != null) {
      this.edges.remove(edgesItem);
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
    Lineage lineage = (Lineage) o;
    return Objects.equals(this.rid, lineage.rid) &&
        Objects.equals(this.resources, lineage.resources) &&
        Objects.equals(this.executions, lineage.executions) &&
        Objects.equals(this.results, lineage.results) &&
        Objects.equals(this.edges, lineage.edges);
  }

  @Override
  public int hashCode() {
    return Objects.hash(rid, resources, executions, results, edges);
  }

  @Override
  public String toString() {
    StringBuilder sb = new StringBuilder();
    sb.append("class Lineage {\n");
    
    sb.append("    rid: ").append(toIndentedString(rid)).append("\n");
    sb.append("    resources: ").append(toIndentedString(resources)).append("\n");
    sb.append("    executions: ").append(toIndentedString(executions)).append("\n");
    sb.append("    results: ").append(toIndentedString(results)).append("\n");
    sb.append("    edges: ").append(toIndentedString(edges)).append("\n");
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
