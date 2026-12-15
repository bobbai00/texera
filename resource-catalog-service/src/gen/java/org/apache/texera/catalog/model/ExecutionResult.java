// Generated from the Texera API contract (api/) by openapi-generator. Do not edit.
package org.apache.texera.catalog.model;

import java.util.ArrayList;
import java.util.Arrays;
import java.util.List;
import java.util.Map;
import org.apache.texera.catalog.model.ResultColumn;

import java.util.Objects;
import com.fasterxml.jackson.annotation.JsonProperty;
import com.fasterxml.jackson.annotation.JsonCreator;
import com.fasterxml.jackson.annotation.JsonValue;
import com.fasterxml.jackson.annotation.JsonTypeName;

/**
 * A page of the result an operator kept in an execution.
 **/

@JsonTypeName("ExecutionResult")

public class ExecutionResult   {
  private List<ResultColumn> columns = new ArrayList<>();
  private List<Map<String, Object>> rows = new ArrayList<>();
  private Long totalRows;

  public ExecutionResult() {
  }

  @JsonCreator
  public ExecutionResult(
    @JsonProperty(required = true, value = "columns") List<ResultColumn> columns,
    @JsonProperty(required = true, value = "rows") List<Map<String, Object>> rows,
    @JsonProperty(required = true, value = "totalRows") Long totalRows
  ) {
    this.columns = columns;
    this.rows = rows;
    this.totalRows = totalRows;
  }

  /**
   **/
  public ExecutionResult columns(List<ResultColumn> columns) {
    this.columns = columns;
    return this;
  }

  
  @JsonProperty(required = true, value = "columns")
  public List<ResultColumn> getColumns() {
    return columns;
  }

  @JsonProperty(required = true, value = "columns")
  public void setColumns(List<ResultColumn> columns) {
    this.columns = columns;
  }

  public ExecutionResult addColumnsItem(ResultColumn columnsItem) {
    if (this.columns == null) {
      this.columns = new ArrayList<>();
    }

    this.columns.add(columnsItem);
    return this;
  }

  public ExecutionResult removeColumnsItem(ResultColumn columnsItem) {
    if (columnsItem != null && this.columns != null) {
      this.columns.remove(columnsItem);
    }

    return this;
  }
  /**
   * The rows of the page, each with its values by the columns&#39; names. A long value is cut to a preview.
   **/
  public ExecutionResult rows(List<Map<String, Object>> rows) {
    this.rows = rows;
    return this;
  }

  
  @JsonProperty(required = true, value = "rows")
  public List<Map<String, Object>> getRows() {
    return rows;
  }

  @JsonProperty(required = true, value = "rows")
  public void setRows(List<Map<String, Object>> rows) {
    this.rows = rows;
  }

  public ExecutionResult addRowsItem(Map<String, Object> rowsItem) {
    if (this.rows == null) {
      this.rows = new ArrayList<>();
    }

    this.rows.add(rowsItem);
    return this;
  }

  public ExecutionResult removeRowsItem(Map<String, Object> rowsItem) {
    if (rowsItem != null && this.rows != null) {
      this.rows.remove(rowsItem);
    }

    return this;
  }
  /**
   * How many rows the whole result has.
   **/
  public ExecutionResult totalRows(Long totalRows) {
    this.totalRows = totalRows;
    return this;
  }

  
  @JsonProperty(required = true, value = "totalRows")
  public Long getTotalRows() {
    return totalRows;
  }

  @JsonProperty(required = true, value = "totalRows")
  public void setTotalRows(Long totalRows) {
    this.totalRows = totalRows;
  }


  @Override
  public boolean equals(Object o) {
    if (this == o) {
      return true;
    }
    if (o == null || getClass() != o.getClass()) {
      return false;
    }
    ExecutionResult executionResult = (ExecutionResult) o;
    return Objects.equals(this.columns, executionResult.columns) &&
        Objects.equals(this.rows, executionResult.rows) &&
        Objects.equals(this.totalRows, executionResult.totalRows);
  }

  @Override
  public int hashCode() {
    return Objects.hash(columns, rows, totalRows);
  }

  @Override
  public String toString() {
    StringBuilder sb = new StringBuilder();
    sb.append("class ExecutionResult {\n");
    
    sb.append("    columns: ").append(toIndentedString(columns)).append("\n");
    sb.append("    rows: ").append(toIndentedString(rows)).append("\n");
    sb.append("    totalRows: ").append(toIndentedString(totalRows)).append("\n");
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
