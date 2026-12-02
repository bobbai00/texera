// Generated from the Texera API contract (api/) by openapi-generator. Do not edit.
package org.apache.texera.catalog.model;


import java.util.Objects;
import com.fasterxml.jackson.annotation.JsonProperty;
import com.fasterxml.jackson.annotation.JsonCreator;
import com.fasterxml.jackson.annotation.JsonValue;
import com.fasterxml.jackson.annotation.JsonTypeName;

/**
 * An operator of a workflow version that an arrow joins: one that reads the source, or was made from it.
 **/

@JsonTypeName("LineagePart")

public class LineagePart   {
  private String operatorId;
  private String operatorName;
  private String _file;
  private String symbol;
  private Boolean executed;

  public LineagePart() {
  }

  @JsonCreator
  public LineagePart(
    @JsonProperty(required = true, value = "operatorId") String operatorId,
    @JsonProperty(required = true, value = "operatorName") String operatorName,
    @JsonProperty(required = true, value = "executed") Boolean executed
  ) {
    this.operatorId = operatorId;
    this.operatorName = operatorName;
    this.executed = executed;
  }

  /**
   **/
  public LineagePart operatorId(String operatorId) {
    this.operatorId = operatorId;
    return this;
  }

  
  @JsonProperty(required = true, value = "operatorId")
  public String getOperatorId() {
    return operatorId;
  }

  @JsonProperty(required = true, value = "operatorId")
  public void setOperatorId(String operatorId) {
    this.operatorId = operatorId;
  }

  /**
   * The operator&#39;s name, as the version has it, or its type.
   **/
  public LineagePart operatorName(String operatorName) {
    this.operatorName = operatorName;
    return this;
  }

  
  @JsonProperty(required = true, value = "operatorName")
  public String getOperatorName() {
    return operatorName;
  }

  @JsonProperty(required = true, value = "operatorName")
  public void setOperatorName(String operatorName) {
    this.operatorName = operatorName;
  }

  /**
   * The file of the source it names: a file of a dataset or model version, or a file of a repository. Absent where it names a version as a whole.
   **/
  public LineagePart _file(String _file) {
    this._file = _file;
    return this;
  }

  
  @JsonProperty("file")
  public String getFile() {
    return _file;
  }

  @JsonProperty("file")
  public void setFile(String _file) {
    this._file = _file;
  }

  /**
   * For a repository: the function the operator was made from.
   **/
  public LineagePart symbol(String symbol) {
    this.symbol = symbol;
    return this;
  }

  
  @JsonProperty("symbol")
  public String getSymbol() {
    return symbol;
  }

  @JsonProperty("symbol")
  public void setSymbol(String symbol) {
    this.symbol = symbol;
  }

  /**
   * An execution of the version executed this operator, or reused its result.
   **/
  public LineagePart executed(Boolean executed) {
    this.executed = executed;
    return this;
  }

  
  @JsonProperty(required = true, value = "executed")
  public Boolean getExecuted() {
    return executed;
  }

  @JsonProperty(required = true, value = "executed")
  public void setExecuted(Boolean executed) {
    this.executed = executed;
  }


  @Override
  public boolean equals(Object o) {
    if (this == o) {
      return true;
    }
    if (o == null || getClass() != o.getClass()) {
      return false;
    }
    LineagePart lineagePart = (LineagePart) o;
    return Objects.equals(this.operatorId, lineagePart.operatorId) &&
        Objects.equals(this.operatorName, lineagePart.operatorName) &&
        Objects.equals(this._file, lineagePart._file) &&
        Objects.equals(this.symbol, lineagePart.symbol) &&
        Objects.equals(this.executed, lineagePart.executed);
  }

  @Override
  public int hashCode() {
    return Objects.hash(operatorId, operatorName, _file, symbol, executed);
  }

  @Override
  public String toString() {
    StringBuilder sb = new StringBuilder();
    sb.append("class LineagePart {\n");
    
    sb.append("    operatorId: ").append(toIndentedString(operatorId)).append("\n");
    sb.append("    operatorName: ").append(toIndentedString(operatorName)).append("\n");
    sb.append("    _file: ").append(toIndentedString(_file)).append("\n");
    sb.append("    symbol: ").append(toIndentedString(symbol)).append("\n");
    sb.append("    executed: ").append(toIndentedString(executed)).append("\n");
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
