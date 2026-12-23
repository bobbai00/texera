// Generated from the Texera API contract (api/) by openapi-generator. Do not edit.
package org.apache.texera.catalog.model;


import java.util.Objects;
import com.fasterxml.jackson.annotation.JsonProperty;
import com.fasterxml.jackson.annotation.JsonCreator;
import com.fasterxml.jackson.annotation.JsonValue;
import com.fasterxml.jackson.annotation.JsonTypeName;

/**
 * One thing that an operation reads into a port. Into a data port: a result, by &#x60;result&#x60; alone. Into a setting or a parameter that takes a version: &#x60;rid&#x60; and &#x60;vno&#x60;, and &#x60;file&#x60; where the port reads one file of it. Into the code port: &#x60;rid&#x60; and &#x60;file&#x60; of an external resource, and &#x60;symbol&#x60; where one function or class is meant.
 **/

@JsonTypeName("OperationRead")

public class OperationRead   {
  private String result;
  private Integer rid;
  private Integer vno;
  private String _file;
  private String symbol;

  public OperationRead() {
  }

  /**
   * For a data port: the result to read, by its id. In a batch, also an operation&#39;s id or the name the batch gives a new operation, for its first result; and, for another of a new operation&#39;s results, that name with the output port, as new1:output-1. A version of a kept result that the workflow has is read the same way, by its id.
   **/
  public OperationRead result(String result) {
    this.result = result;
    return this;
  }

  
  @JsonProperty("result")
  public String getResult() {
    return result;
  }

  @JsonProperty("result")
  public void setResult(String result) {
    this.result = result;
  }

  /**
   * For a setting or a parameter: the rid of the dataset or the model whose version is read. For the code port: the rid of the external resource.
   **/
  public OperationRead rid(Integer rid) {
    this.rid = rid;
    return this;
  }

  
  @JsonProperty("rid")
  public Integer getRid() {
    return rid;
  }

  @JsonProperty("rid")
  public void setRid(Integer rid) {
    this.rid = rid;
  }

  /**
   * For a setting or a parameter: which version of the dataset or the model.
   **/
  public OperationRead vno(Integer vno) {
    this.vno = vno;
    return this;
  }

  
  @JsonProperty("vno")
  public Integer getVno() {
    return vno;
  }

  @JsonProperty("vno")
  public void setVno(Integer vno) {
    this.vno = vno;
  }

  /**
   * For a setting that names a file: the file of the version, by its path in it. For the code port: the file of the external resource, such as src/fit.py.
   **/
  public OperationRead _file(String _file) {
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
   * For the code port: the function or the class in the file whose work the operation does.
   **/
  public OperationRead symbol(String symbol) {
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


  @Override
  public boolean equals(Object o) {
    if (this == o) {
      return true;
    }
    if (o == null || getClass() != o.getClass()) {
      return false;
    }
    OperationRead operationRead = (OperationRead) o;
    return Objects.equals(this.result, operationRead.result) &&
        Objects.equals(this.rid, operationRead.rid) &&
        Objects.equals(this.vno, operationRead.vno) &&
        Objects.equals(this._file, operationRead._file) &&
        Objects.equals(this.symbol, operationRead.symbol);
  }

  @Override
  public int hashCode() {
    return Objects.hash(result, rid, vno, _file, symbol);
  }

  @Override
  public String toString() {
    StringBuilder sb = new StringBuilder();
    sb.append("class OperationRead {\n");
    
    sb.append("    result: ").append(toIndentedString(result)).append("\n");
    sb.append("    rid: ").append(toIndentedString(rid)).append("\n");
    sb.append("    vno: ").append(toIndentedString(vno)).append("\n");
    sb.append("    _file: ").append(toIndentedString(_file)).append("\n");
    sb.append("    symbol: ").append(toIndentedString(symbol)).append("\n");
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
