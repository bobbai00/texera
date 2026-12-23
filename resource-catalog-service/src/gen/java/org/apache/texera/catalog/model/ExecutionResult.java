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
 * Rows of a result that an execution kept.
 **/

@JsonTypeName("ExecutionResult")

public class ExecutionResult   {
  private String result;
  private List<ResultColumn> columns;
  private Long totalRows;
  private Boolean chart;
  private String notDrawn;
  private List<Map<String, Object>> rows;

  public ExecutionResult() {
  }

  @JsonCreator
  public ExecutionResult(
    @JsonProperty(required = true, value = "result") String result,
    @JsonProperty(required = true, value = "columns") List<ResultColumn> columns,
    @JsonProperty(required = true, value = "totalRows") Long totalRows,
    @JsonProperty(required = true, value = "rows") List<Map<String, Object>> rows
  ) {
    this.result = result;
    this.columns = columns;
    this.totalRows = totalRows;
    this.rows = rows;
  }

  /**
   * The result, by its id on the workflow.
   **/
  public ExecutionResult result(String result) {
    this.result = result;
    return this;
  }

  
  @JsonProperty(required = true, value = "result")
  public String getResult() {
    return result;
  }

  @JsonProperty(required = true, value = "result")
  public void setResult(String result) {
    this.result = result;
  }

  /**
   * Its columns. None for a chart.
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
   * How many rows the whole result has. None for a chart.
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

  /**
   * True for a chart: it has no rows to read, and is looked at in Texera.
   **/
  public ExecutionResult chart(Boolean chart) {
    this.chart = chart;
    return this;
  }

  
  @JsonProperty("chart")
  public Boolean getChart() {
    return chart;
  }

  @JsonProperty("chart")
  public void setChart(Boolean chart) {
    this.chart = chart;
  }

  /**
   * Why a chart could not be drawn, in its own words, such as a column it needs that was not named. An operator whose chart could not be drawn still completes.
   **/
  public ExecutionResult notDrawn(String notDrawn) {
    this.notDrawn = notDrawn;
    return this;
  }

  
  @JsonProperty("notDrawn")
  public String getNotDrawn() {
    return notDrawn;
  }

  @JsonProperty("notDrawn")
  public void setNotDrawn(String notDrawn) {
    this.notDrawn = notDrawn;
  }

  /**
   * The rows, each with its values by the columns&#39; names. A long value is cut to a preview. None for a chart.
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

  @Override
  public boolean equals(Object o) {
    if (this == o) {
      return true;
    }
    if (o == null || getClass() != o.getClass()) {
      return false;
    }
    ExecutionResult executionResult = (ExecutionResult) o;
    return Objects.equals(this.result, executionResult.result) &&
        Objects.equals(this.columns, executionResult.columns) &&
        Objects.equals(this.totalRows, executionResult.totalRows) &&
        Objects.equals(this.chart, executionResult.chart) &&
        Objects.equals(this.notDrawn, executionResult.notDrawn) &&
        Objects.equals(this.rows, executionResult.rows);
  }

  @Override
  public int hashCode() {
    return Objects.hash(result, columns, totalRows, chart, notDrawn, rows);
  }

  @Override
  public String toString() {
    StringBuilder sb = new StringBuilder();
    sb.append("class ExecutionResult {\n");
    
    sb.append("    result: ").append(toIndentedString(result)).append("\n");
    sb.append("    columns: ").append(toIndentedString(columns)).append("\n");
    sb.append("    totalRows: ").append(toIndentedString(totalRows)).append("\n");
    sb.append("    chart: ").append(toIndentedString(chart)).append("\n");
    sb.append("    notDrawn: ").append(toIndentedString(notDrawn)).append("\n");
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
