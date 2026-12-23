// Generated from the Texera API contract (api/) by openapi-generator. Do not edit.
package org.apache.texera.catalog.model;

import java.util.ArrayList;
import java.util.Arrays;
import java.util.List;
import org.apache.texera.catalog.model.ResultColumn;

import java.util.Objects;
import com.fasterxml.jackson.annotation.JsonProperty;
import com.fasterxml.jackson.annotation.JsonCreator;
import com.fasterxml.jackson.annotation.JsonValue;
import com.fasterxml.jackson.annotation.JsonTypeName;

/**
 * A result an operation makes.
 **/

@JsonTypeName("OperationResult")

public class OperationResult   {
  private String id;
  private Boolean kept;
  private List<ResultColumn> columns;
  private Integer execution;
  private Long rows;

  public OperationResult() {
  }

  @JsonCreator
  public OperationResult(
    @JsonProperty(required = true, value = "id") String id,
    @JsonProperty(required = true, value = "kept") Boolean kept
  ) {
    this.id = id;
    this.kept = kept;
  }

  /**
   * Its id on the workflow, by which it is read and executed up to.
   **/
  public OperationResult id(String id) {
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
   * Whether the workflow keeps it: each execution that computes it anew adds a version of it.
   **/
  public OperationResult kept(Boolean kept) {
    this.kept = kept;
    return this;
  }

  
  @JsonProperty(required = true, value = "kept")
  public Boolean getKept() {
    return kept;
  }

  @JsonProperty(required = true, value = "kept")
  public void setKept(Boolean kept) {
    this.kept = kept;
  }

  /**
   * Its columns, where the workflow compiles as far as it.
   **/
  public OperationResult columns(List<ResultColumn> columns) {
    this.columns = columns;
    return this;
  }

  
  @JsonProperty("columns")
  public List<ResultColumn> getColumns() {
    return columns;
  }

  @JsonProperty("columns")
  public void setColumns(List<ResultColumn> columns) {
    this.columns = columns;
  }

  public OperationResult addColumnsItem(ResultColumn columnsItem) {
    if (this.columns == null) {
      this.columns = new ArrayList<>();
    }

    this.columns.add(columnsItem);
    return this;
  }

  public OperationResult removeColumnsItem(ResultColumn columnsItem) {
    if (columnsItem != null && this.columns != null) {
      this.columns.remove(columnsItem);
    }

    return this;
  }
  /**
   * The newest execution of the caller&#39;s that has this result as the workflow would make it now: its rows are read with that execution&#39;s id. Absent where there is none, as after a change to what it is made from.
   **/
  public OperationResult execution(Integer execution) {
    this.execution = execution;
    return this;
  }

  
  @JsonProperty("execution")
  public Integer getExecution() {
    return execution;
  }

  @JsonProperty("execution")
  public void setExecution(Integer execution) {
    this.execution = execution;
  }

  /**
   * How many rows it has in that execution.
   **/
  public OperationResult rows(Long rows) {
    this.rows = rows;
    return this;
  }

  
  @JsonProperty("rows")
  public Long getRows() {
    return rows;
  }

  @JsonProperty("rows")
  public void setRows(Long rows) {
    this.rows = rows;
  }


  @Override
  public boolean equals(Object o) {
    if (this == o) {
      return true;
    }
    if (o == null || getClass() != o.getClass()) {
      return false;
    }
    OperationResult operationResult = (OperationResult) o;
    return Objects.equals(this.id, operationResult.id) &&
        Objects.equals(this.kept, operationResult.kept) &&
        Objects.equals(this.columns, operationResult.columns) &&
        Objects.equals(this.execution, operationResult.execution) &&
        Objects.equals(this.rows, operationResult.rows);
  }

  @Override
  public int hashCode() {
    return Objects.hash(id, kept, columns, execution, rows);
  }

  @Override
  public String toString() {
    StringBuilder sb = new StringBuilder();
    sb.append("class OperationResult {\n");
    
    sb.append("    id: ").append(toIndentedString(id)).append("\n");
    sb.append("    kept: ").append(toIndentedString(kept)).append("\n");
    sb.append("    columns: ").append(toIndentedString(columns)).append("\n");
    sb.append("    execution: ").append(toIndentedString(execution)).append("\n");
    sb.append("    rows: ").append(toIndentedString(rows)).append("\n");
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
