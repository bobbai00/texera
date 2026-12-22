// Generated from the Texera API contract (api/) by openapi-generator. Do not edit.
package org.apache.texera.common.compiler.workflow;


import java.util.Objects;
import com.fasterxml.jackson.annotation.JsonProperty;
import com.fasterxml.jackson.annotation.JsonCreator;
import com.fasterxml.jackson.annotation.JsonValue;
import com.fasterxml.jackson.annotation.JsonTypeName;

/**
 * A resource that one input port of an operation reads: a \&quot;reads\&quot; edge.
 **/

@JsonTypeName("Read")

public class Read   {
  private String id;
  private String resource;
  private String operation;
  private String port;
  private String _file;
  private String symbol;

  public Read() {
  }

  @JsonCreator
  public Read(
    @JsonProperty(required = true, value = "id") String id,
    @JsonProperty(required = true, value = "resource") String resource,
    @JsonProperty(required = true, value = "operation") String operation,
    @JsonProperty(required = true, value = "port") String port
  ) {
    this.id = id;
    this.resource = resource;
    this.operation = operation;
    this.port = port;
  }

  /**
   * Its id on the workflow.
   **/
  public Read id(String id) {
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
   * What is read: a version, an external resource, a result or a version of a result, by its id on the workflow.
   **/
  public Read resource(String resource) {
    this.resource = resource;
    return this;
  }

  
  @JsonProperty(required = true, value = "resource")
  public String getResource() {
    return resource;
  }

  @JsonProperty(required = true, value = "resource")
  public void setResource(String resource) {
    this.resource = resource;
  }

  /**
   * The operation that reads it, by its id.
   **/
  public Read operation(String operation) {
    this.operation = operation;
    return this;
  }

  
  @JsonProperty(required = true, value = "operation")
  public String getOperation() {
    return operation;
  }

  @JsonProperty(required = true, value = "operation")
  public void setOperation(String operation) {
    this.operation = operation;
  }

  /**
   * The port it is read into. A data port, by its id (input-0), reads results and versions of results. The other ports stand for a setting, and each takes one resource: setting:&lt;key&gt; is a setting that names a file or a version, such as a scan&#39;s file, and parameter:&lt;name&gt; a parameter of a UDF that takes a version. The code port, code, takes one read of an external resource for each file the operation&#39;s code was made from.
   **/
  public Read port(String port) {
    this.port = port;
    return this;
  }

  
  @JsonProperty(required = true, value = "port")
  public String getPort() {
    return port;
  }

  @JsonProperty(required = true, value = "port")
  public void setPort(String port) {
    this.port = port;
  }

  /**
   * The file that is read: of a version, where the setting names a file; of an external resource, the file the code was made from.
   **/
  public Read _file(String _file) {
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
   * Of the file the code was made from, the function or the class it was made from.
   **/
  public Read symbol(String symbol) {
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
    Read read = (Read) o;
    return Objects.equals(this.id, read.id) &&
        Objects.equals(this.resource, read.resource) &&
        Objects.equals(this.operation, read.operation) &&
        Objects.equals(this.port, read.port) &&
        Objects.equals(this._file, read._file) &&
        Objects.equals(this.symbol, read.symbol);
  }

  @Override
  public int hashCode() {
    return Objects.hash(id, resource, operation, port, _file, symbol);
  }

  @Override
  public String toString() {
    StringBuilder sb = new StringBuilder();
    sb.append("class Read {\n");
    
    sb.append("    id: ").append(toIndentedString(id)).append("\n");
    sb.append("    resource: ").append(toIndentedString(resource)).append("\n");
    sb.append("    operation: ").append(toIndentedString(operation)).append("\n");
    sb.append("    port: ").append(toIndentedString(port)).append("\n");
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
