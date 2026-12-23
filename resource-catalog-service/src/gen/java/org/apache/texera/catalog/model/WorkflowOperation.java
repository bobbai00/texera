// Generated from the Texera API contract (api/) by openapi-generator. Do not edit.
package org.apache.texera.catalog.model;

import java.util.ArrayList;
import java.util.Arrays;
import java.util.HashMap;
import java.util.List;
import java.util.Map;
import org.apache.texera.catalog.model.OperationRead;
import org.apache.texera.catalog.model.OperationResult;

import java.util.Objects;
import com.fasterxml.jackson.annotation.JsonProperty;
import com.fasterxml.jackson.annotation.JsonCreator;
import com.fasterxml.jackson.annotation.JsonValue;
import com.fasterxml.jackson.annotation.JsonTypeName;

/**
 * An operation of a workflow: an operator with its settings, what it reads, and the results it makes.
 **/

@JsonTypeName("WorkflowOperation")

public class WorkflowOperation   {
  private String id;
  private String operatorType;
  private String name;
  private Map<String, Object> settings;
  private Map<String, List<OperationRead>> reads;
  private List<OperationResult> results;
  private Boolean disabled;
  private String problem;

  public WorkflowOperation() {
  }

  @JsonCreator
  public WorkflowOperation(
    @JsonProperty(required = true, value = "id") String id,
    @JsonProperty(required = true, value = "operatorType") String operatorType,
    @JsonProperty(required = true, value = "settings") Map<String, Object> settings,
    @JsonProperty(required = true, value = "reads") Map<String, List<OperationRead>> reads,
    @JsonProperty(required = true, value = "results") List<OperationResult> results
  ) {
    this.id = id;
    this.operatorType = operatorType;
    this.settings = settings;
    this.reads = reads;
    this.results = results;
  }

  /**
   * Its id on the workflow, which is also its operator&#39;s id in an execution.
   **/
  public WorkflowOperation id(String id) {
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
   * Its operator type, such as CSVFileScan.
   **/
  public WorkflowOperation operatorType(String operatorType) {
    this.operatorType = operatorType;
    return this;
  }

  
  @JsonProperty(required = true, value = "operatorType")
  public String getOperatorType() {
    return operatorType;
  }

  @JsonProperty(required = true, value = "operatorType")
  public void setOperatorType(String operatorType) {
    this.operatorType = operatorType;
  }

  /**
   * The name it goes by on the canvas.
   **/
  public WorkflowOperation name(String name) {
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
   * The values of its settings. A setting that a version is read into is not among them: the read is.
   **/
  public WorkflowOperation settings(Map<String, Object> settings) {
    this.settings = settings;
    return this;
  }

  
  @JsonProperty(required = true, value = "settings")
  public Map<String, Object> getSettings() {
    return settings;
  }

  @JsonProperty(required = true, value = "settings")
  public void setSettings(Map<String, Object> settings) {
    this.settings = settings;
  }

  public WorkflowOperation putSettingsItem(String key, Object settingsItem) {
    if (this.settings == null) {
      this.settings = new HashMap<>();
    }

    this.settings.put(key, settingsItem);
    return this;
  }

  public WorkflowOperation removeSettingsItem(String key) {
    if (this.settings != null) {
      this.settings.remove(key);
    }

    return this;
  }
  /**
   * What it reads, by port: input-0, input-1 and so on, setting:&lt;key&gt;, parameter:&lt;name&gt;, or code.
   **/
  public WorkflowOperation reads(Map<String, List<OperationRead>> reads) {
    this.reads = reads;
    return this;
  }

  
  @JsonProperty(required = true, value = "reads")
  public Map<String, List<OperationRead>> getReads() {
    return reads;
  }

  @JsonProperty(required = true, value = "reads")
  public void setReads(Map<String, List<OperationRead>> reads) {
    this.reads = reads;
  }

  public WorkflowOperation putReadsItem(String key, List<OperationRead> readsItem) {
    if (this.reads == null) {
      this.reads = new HashMap<>();
    }

    this.reads.put(key, readsItem);
    return this;
  }

  public WorkflowOperation removeReadsItem(String key) {
    if (this.reads != null) {
      this.reads.remove(key);
    }

    return this;
  }
  /**
   * The results it makes, one for each of its output ports.
   **/
  public WorkflowOperation results(List<OperationResult> results) {
    this.results = results;
    return this;
  }

  
  @JsonProperty(required = true, value = "results")
  public List<OperationResult> getResults() {
    return results;
  }

  @JsonProperty(required = true, value = "results")
  public void setResults(List<OperationResult> results) {
    this.results = results;
  }

  public WorkflowOperation addResultsItem(OperationResult resultsItem) {
    if (this.results == null) {
      this.results = new ArrayList<>();
    }

    this.results.add(resultsItem);
    return this;
  }

  public WorkflowOperation removeResultsItem(OperationResult resultsItem) {
    if (resultsItem != null && this.results != null) {
      this.results.remove(resultsItem);
    }

    return this;
  }
  /**
   * True for an operation that executions leave out. Only a person turns that off, on the canvas.
   **/
  public WorkflowOperation disabled(Boolean disabled) {
    this.disabled = disabled;
    return this;
  }

  
  @JsonProperty("disabled")
  public Boolean getDisabled() {
    return disabled;
  }

  @JsonProperty("disabled")
  public void setDisabled(Boolean disabled) {
    this.disabled = disabled;
  }

  /**
   * Why it cannot be executed as it is, as the canvas says it.
   **/
  public WorkflowOperation problem(String problem) {
    this.problem = problem;
    return this;
  }

  
  @JsonProperty("problem")
  public String getProblem() {
    return problem;
  }

  @JsonProperty("problem")
  public void setProblem(String problem) {
    this.problem = problem;
  }


  @Override
  public boolean equals(Object o) {
    if (this == o) {
      return true;
    }
    if (o == null || getClass() != o.getClass()) {
      return false;
    }
    WorkflowOperation workflowOperation = (WorkflowOperation) o;
    return Objects.equals(this.id, workflowOperation.id) &&
        Objects.equals(this.operatorType, workflowOperation.operatorType) &&
        Objects.equals(this.name, workflowOperation.name) &&
        Objects.equals(this.settings, workflowOperation.settings) &&
        Objects.equals(this.reads, workflowOperation.reads) &&
        Objects.equals(this.results, workflowOperation.results) &&
        Objects.equals(this.disabled, workflowOperation.disabled) &&
        Objects.equals(this.problem, workflowOperation.problem);
  }

  @Override
  public int hashCode() {
    return Objects.hash(id, operatorType, name, settings, reads, results, disabled, problem);
  }

  @Override
  public String toString() {
    StringBuilder sb = new StringBuilder();
    sb.append("class WorkflowOperation {\n");
    
    sb.append("    id: ").append(toIndentedString(id)).append("\n");
    sb.append("    operatorType: ").append(toIndentedString(operatorType)).append("\n");
    sb.append("    name: ").append(toIndentedString(name)).append("\n");
    sb.append("    settings: ").append(toIndentedString(settings)).append("\n");
    sb.append("    reads: ").append(toIndentedString(reads)).append("\n");
    sb.append("    results: ").append(toIndentedString(results)).append("\n");
    sb.append("    disabled: ").append(toIndentedString(disabled)).append("\n");
    sb.append("    problem: ").append(toIndentedString(problem)).append("\n");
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
