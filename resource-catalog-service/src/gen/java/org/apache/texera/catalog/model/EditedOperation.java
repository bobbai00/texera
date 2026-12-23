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
 * An operation as a batch left it, without its settings, which are as the batch wrote them over what they were.
 **/

@JsonTypeName("EditedOperation")

public class EditedOperation   {
  private String id;
  private String operatorType;
  private String name;
  private Map<String, List<OperationRead>> reads;
  private List<OperationResult> results;
  private Boolean disabled;
  private String problem;
  private String writtenAs;

  public EditedOperation() {
  }

  @JsonCreator
  public EditedOperation(
    @JsonProperty(required = true, value = "id") String id,
    @JsonProperty(required = true, value = "operatorType") String operatorType,
    @JsonProperty(required = true, value = "reads") Map<String, List<OperationRead>> reads,
    @JsonProperty(required = true, value = "results") List<OperationResult> results
  ) {
    this.id = id;
    this.operatorType = operatorType;
    this.reads = reads;
    this.results = results;
  }

  /**
   * Its id on the workflow, which is also its operator&#39;s id in an execution.
   **/
  public EditedOperation id(String id) {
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
  public EditedOperation operatorType(String operatorType) {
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
  public EditedOperation name(String name) {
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
   * What it reads, by port: input-0, input-1 and so on, setting:&lt;key&gt;, parameter:&lt;name&gt;, or code.
   **/
  public EditedOperation reads(Map<String, List<OperationRead>> reads) {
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

  public EditedOperation putReadsItem(String key, List<OperationRead> readsItem) {
    if (this.reads == null) {
      this.reads = new HashMap<>();
    }

    this.reads.put(key, readsItem);
    return this;
  }

  public EditedOperation removeReadsItem(String key) {
    if (this.reads != null) {
      this.reads.remove(key);
    }

    return this;
  }
  /**
   * The results it makes, one for each of its output ports.
   **/
  public EditedOperation results(List<OperationResult> results) {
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

  public EditedOperation addResultsItem(OperationResult resultsItem) {
    if (this.results == null) {
      this.results = new ArrayList<>();
    }

    this.results.add(resultsItem);
    return this;
  }

  public EditedOperation removeResultsItem(OperationResult resultsItem) {
    if (resultsItem != null && this.results != null) {
      this.results.remove(resultsItem);
    }

    return this;
  }
  /**
   * True for an operation that executions leave out. Only a person turns that off, on the canvas.
   **/
  public EditedOperation disabled(Boolean disabled) {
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
  public EditedOperation problem(String problem) {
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

  /**
   * The name the batch gave it, for an operation the batch added.
   **/
  public EditedOperation writtenAs(String writtenAs) {
    this.writtenAs = writtenAs;
    return this;
  }

  
  @JsonProperty("writtenAs")
  public String getWrittenAs() {
    return writtenAs;
  }

  @JsonProperty("writtenAs")
  public void setWrittenAs(String writtenAs) {
    this.writtenAs = writtenAs;
  }


  @Override
  public boolean equals(Object o) {
    if (this == o) {
      return true;
    }
    if (o == null || getClass() != o.getClass()) {
      return false;
    }
    EditedOperation editedOperation = (EditedOperation) o;
    return Objects.equals(this.id, editedOperation.id) &&
        Objects.equals(this.operatorType, editedOperation.operatorType) &&
        Objects.equals(this.name, editedOperation.name) &&
        Objects.equals(this.reads, editedOperation.reads) &&
        Objects.equals(this.results, editedOperation.results) &&
        Objects.equals(this.disabled, editedOperation.disabled) &&
        Objects.equals(this.problem, editedOperation.problem) &&
        Objects.equals(this.writtenAs, editedOperation.writtenAs);
  }

  @Override
  public int hashCode() {
    return Objects.hash(id, operatorType, name, reads, results, disabled, problem, writtenAs);
  }

  @Override
  public String toString() {
    StringBuilder sb = new StringBuilder();
    sb.append("class EditedOperation {\n");
    
    sb.append("    id: ").append(toIndentedString(id)).append("\n");
    sb.append("    operatorType: ").append(toIndentedString(operatorType)).append("\n");
    sb.append("    name: ").append(toIndentedString(name)).append("\n");
    sb.append("    reads: ").append(toIndentedString(reads)).append("\n");
    sb.append("    results: ").append(toIndentedString(results)).append("\n");
    sb.append("    disabled: ").append(toIndentedString(disabled)).append("\n");
    sb.append("    problem: ").append(toIndentedString(problem)).append("\n");
    sb.append("    writtenAs: ").append(toIndentedString(writtenAs)).append("\n");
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
