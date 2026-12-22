// Generated from the Texera API contract (api/) by openapi-generator. Do not edit.
package org.apache.texera.common.compiler.workflow;

import java.util.ArrayList;
import java.util.Arrays;
import java.util.List;
import org.apache.texera.common.compiler.workflow.ExternalResourceNode;
import org.apache.texera.common.compiler.workflow.Note;
import org.apache.texera.common.compiler.workflow.OperationNode;
import org.apache.texera.common.compiler.workflow.Read;
import org.apache.texera.common.compiler.workflow.ResultNode;
import org.apache.texera.common.compiler.workflow.ResultVersionNode;
import org.apache.texera.common.compiler.workflow.VersionNode;
import org.apache.texera.common.compiler.workflow.WorkflowSettings;

import java.util.Objects;
import com.fasterxml.jackson.annotation.JsonProperty;
import com.fasterxml.jackson.annotation.JsonCreator;
import com.fasterxml.jackson.annotation.JsonValue;
import com.fasterxml.jackson.annotation.JsonTypeName;

/**
 * A workflow&#39;s content: its resources, its operations, what each operation reads, its notes and its settings. Each id is unique in the content.
 **/

@JsonTypeName("WorkflowContent")

public class WorkflowContent   {
  private List<VersionNode> versions = new ArrayList<>();
  private List<ExternalResourceNode> externalResources = new ArrayList<>();
  private List<ResultNode> results = new ArrayList<>();
  private List<ResultVersionNode> resultVersions = new ArrayList<>();
  private List<OperationNode> operations = new ArrayList<>();
  private List<Read> reads = new ArrayList<>();
  private List<Note> notes = new ArrayList<>();
  private WorkflowSettings settings;

  public WorkflowContent() {
  }

  @JsonCreator
  public WorkflowContent(
    @JsonProperty(required = true, value = "versions") List<VersionNode> versions,
    @JsonProperty(required = true, value = "externalResources") List<ExternalResourceNode> externalResources,
    @JsonProperty(required = true, value = "results") List<ResultNode> results,
    @JsonProperty(required = true, value = "resultVersions") List<ResultVersionNode> resultVersions,
    @JsonProperty(required = true, value = "operations") List<OperationNode> operations,
    @JsonProperty(required = true, value = "reads") List<Read> reads,
    @JsonProperty(required = true, value = "notes") List<Note> notes,
    @JsonProperty(required = true, value = "settings") WorkflowSettings settings
  ) {
    this.versions = versions;
    this.externalResources = externalResources;
    this.results = results;
    this.resultVersions = resultVersions;
    this.operations = operations;
    this.reads = reads;
    this.notes = notes;
    this.settings = settings;
  }

  /**
   **/
  public WorkflowContent versions(List<VersionNode> versions) {
    this.versions = versions;
    return this;
  }

  
  @JsonProperty(required = true, value = "versions")
  public List<VersionNode> getVersions() {
    return versions;
  }

  @JsonProperty(required = true, value = "versions")
  public void setVersions(List<VersionNode> versions) {
    this.versions = versions;
  }

  public WorkflowContent addVersionsItem(VersionNode versionsItem) {
    if (this.versions == null) {
      this.versions = new ArrayList<>();
    }

    this.versions.add(versionsItem);
    return this;
  }

  public WorkflowContent removeVersionsItem(VersionNode versionsItem) {
    if (versionsItem != null && this.versions != null) {
      this.versions.remove(versionsItem);
    }

    return this;
  }
  /**
   **/
  public WorkflowContent externalResources(List<ExternalResourceNode> externalResources) {
    this.externalResources = externalResources;
    return this;
  }

  
  @JsonProperty(required = true, value = "externalResources")
  public List<ExternalResourceNode> getExternalResources() {
    return externalResources;
  }

  @JsonProperty(required = true, value = "externalResources")
  public void setExternalResources(List<ExternalResourceNode> externalResources) {
    this.externalResources = externalResources;
  }

  public WorkflowContent addExternalResourcesItem(ExternalResourceNode externalResourcesItem) {
    if (this.externalResources == null) {
      this.externalResources = new ArrayList<>();
    }

    this.externalResources.add(externalResourcesItem);
    return this;
  }

  public WorkflowContent removeExternalResourcesItem(ExternalResourceNode externalResourcesItem) {
    if (externalResourcesItem != null && this.externalResources != null) {
      this.externalResources.remove(externalResourcesItem);
    }

    return this;
  }
  /**
   **/
  public WorkflowContent results(List<ResultNode> results) {
    this.results = results;
    return this;
  }

  
  @JsonProperty(required = true, value = "results")
  public List<ResultNode> getResults() {
    return results;
  }

  @JsonProperty(required = true, value = "results")
  public void setResults(List<ResultNode> results) {
    this.results = results;
  }

  public WorkflowContent addResultsItem(ResultNode resultsItem) {
    if (this.results == null) {
      this.results = new ArrayList<>();
    }

    this.results.add(resultsItem);
    return this;
  }

  public WorkflowContent removeResultsItem(ResultNode resultsItem) {
    if (resultsItem != null && this.results != null) {
      this.results.remove(resultsItem);
    }

    return this;
  }
  /**
   **/
  public WorkflowContent resultVersions(List<ResultVersionNode> resultVersions) {
    this.resultVersions = resultVersions;
    return this;
  }

  
  @JsonProperty(required = true, value = "resultVersions")
  public List<ResultVersionNode> getResultVersions() {
    return resultVersions;
  }

  @JsonProperty(required = true, value = "resultVersions")
  public void setResultVersions(List<ResultVersionNode> resultVersions) {
    this.resultVersions = resultVersions;
  }

  public WorkflowContent addResultVersionsItem(ResultVersionNode resultVersionsItem) {
    if (this.resultVersions == null) {
      this.resultVersions = new ArrayList<>();
    }

    this.resultVersions.add(resultVersionsItem);
    return this;
  }

  public WorkflowContent removeResultVersionsItem(ResultVersionNode resultVersionsItem) {
    if (resultVersionsItem != null && this.resultVersions != null) {
      this.resultVersions.remove(resultVersionsItem);
    }

    return this;
  }
  /**
   **/
  public WorkflowContent operations(List<OperationNode> operations) {
    this.operations = operations;
    return this;
  }

  
  @JsonProperty(required = true, value = "operations")
  public List<OperationNode> getOperations() {
    return operations;
  }

  @JsonProperty(required = true, value = "operations")
  public void setOperations(List<OperationNode> operations) {
    this.operations = operations;
  }

  public WorkflowContent addOperationsItem(OperationNode operationsItem) {
    if (this.operations == null) {
      this.operations = new ArrayList<>();
    }

    this.operations.add(operationsItem);
    return this;
  }

  public WorkflowContent removeOperationsItem(OperationNode operationsItem) {
    if (operationsItem != null && this.operations != null) {
      this.operations.remove(operationsItem);
    }

    return this;
  }
  /**
   **/
  public WorkflowContent reads(List<Read> reads) {
    this.reads = reads;
    return this;
  }

  
  @JsonProperty(required = true, value = "reads")
  public List<Read> getReads() {
    return reads;
  }

  @JsonProperty(required = true, value = "reads")
  public void setReads(List<Read> reads) {
    this.reads = reads;
  }

  public WorkflowContent addReadsItem(Read readsItem) {
    if (this.reads == null) {
      this.reads = new ArrayList<>();
    }

    this.reads.add(readsItem);
    return this;
  }

  public WorkflowContent removeReadsItem(Read readsItem) {
    if (readsItem != null && this.reads != null) {
      this.reads.remove(readsItem);
    }

    return this;
  }
  /**
   **/
  public WorkflowContent notes(List<Note> notes) {
    this.notes = notes;
    return this;
  }

  
  @JsonProperty(required = true, value = "notes")
  public List<Note> getNotes() {
    return notes;
  }

  @JsonProperty(required = true, value = "notes")
  public void setNotes(List<Note> notes) {
    this.notes = notes;
  }

  public WorkflowContent addNotesItem(Note notesItem) {
    if (this.notes == null) {
      this.notes = new ArrayList<>();
    }

    this.notes.add(notesItem);
    return this;
  }

  public WorkflowContent removeNotesItem(Note notesItem) {
    if (notesItem != null && this.notes != null) {
      this.notes.remove(notesItem);
    }

    return this;
  }
  /**
   **/
  public WorkflowContent settings(WorkflowSettings settings) {
    this.settings = settings;
    return this;
  }

  
  @JsonProperty(required = true, value = "settings")
  public WorkflowSettings getSettings() {
    return settings;
  }

  @JsonProperty(required = true, value = "settings")
  public void setSettings(WorkflowSettings settings) {
    this.settings = settings;
  }


  @Override
  public boolean equals(Object o) {
    if (this == o) {
      return true;
    }
    if (o == null || getClass() != o.getClass()) {
      return false;
    }
    WorkflowContent workflowContent = (WorkflowContent) o;
    return Objects.equals(this.versions, workflowContent.versions) &&
        Objects.equals(this.externalResources, workflowContent.externalResources) &&
        Objects.equals(this.results, workflowContent.results) &&
        Objects.equals(this.resultVersions, workflowContent.resultVersions) &&
        Objects.equals(this.operations, workflowContent.operations) &&
        Objects.equals(this.reads, workflowContent.reads) &&
        Objects.equals(this.notes, workflowContent.notes) &&
        Objects.equals(this.settings, workflowContent.settings);
  }

  @Override
  public int hashCode() {
    return Objects.hash(versions, externalResources, results, resultVersions, operations, reads, notes, settings);
  }

  @Override
  public String toString() {
    StringBuilder sb = new StringBuilder();
    sb.append("class WorkflowContent {\n");
    
    sb.append("    versions: ").append(toIndentedString(versions)).append("\n");
    sb.append("    externalResources: ").append(toIndentedString(externalResources)).append("\n");
    sb.append("    results: ").append(toIndentedString(results)).append("\n");
    sb.append("    resultVersions: ").append(toIndentedString(resultVersions)).append("\n");
    sb.append("    operations: ").append(toIndentedString(operations)).append("\n");
    sb.append("    reads: ").append(toIndentedString(reads)).append("\n");
    sb.append("    notes: ").append(toIndentedString(notes)).append("\n");
    sb.append("    settings: ").append(toIndentedString(settings)).append("\n");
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
