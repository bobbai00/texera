// Generated from the Texera API contract (api/) by openapi-generator. Do not edit.
package org.apache.texera.catalog.model;

import org.apache.texera.catalog.model.OperatorExecutionRef;
import org.apache.texera.catalog.model.ResourceKind;

import java.util.Objects;
import com.fasterxml.jackson.annotation.JsonProperty;
import com.fasterxml.jackson.annotation.JsonCreator;
import com.fasterxml.jackson.annotation.JsonValue;
import com.fasterxml.jackson.annotation.JsonTypeName;

/**
 * What an operation read in an execution: a read of the version of the workflow that ran.
 **/

@JsonTypeName("OperatorRead")

public class OperatorRead   {
  private String port;
  private String node;
  private Integer rid;
  private ResourceKind kind;
  private String name;
  private Integer vno;
  private String _file;
  private String symbol;
  private String revision;
  private String operation;
  private OperatorExecutionRef madeBy;

  public OperatorRead() {
  }

  @JsonCreator
  public OperatorRead(
    @JsonProperty(required = true, value = "port") String port,
    @JsonProperty(required = true, value = "node") String node
  ) {
    this.port = port;
    this.node = node;
  }

  /**
   * The port it is read into: a data port by its id (input-0), setting:&lt;key&gt;, parameter:&lt;name&gt; or code.
   **/
  public OperatorRead port(String port) {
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
   * What is read, by its id in the version: a version of a dataset or a model, an external resource, a result the workflow makes, or a version of a result a workflow keeps.
   **/
  public OperatorRead node(String node) {
    this.node = node;
    return this;
  }

  
  @JsonProperty(required = true, value = "node")
  public String getNode() {
    return node;
  }

  @JsonProperty(required = true, value = "node")
  public void setNode(String node) {
    this.node = node;
  }

  /**
   * The resource read, for all but a result the workflow makes.
   **/
  public OperatorRead rid(Integer rid) {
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
   **/
  public OperatorRead kind(ResourceKind kind) {
    this.kind = kind;
    return this;
  }

  
  @JsonProperty("kind")
  public ResourceKind getKind() {
    return kind;
  }

  @JsonProperty("kind")
  public void setKind(ResourceKind kind) {
    this.kind = kind;
  }

  /**
   * The resource&#39;s name, for one the caller may read.
   **/
  public OperatorRead name(String name) {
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
   * Which version of it, for a dataset, a model or a result a workflow keeps.
   **/
  public OperatorRead vno(Integer vno) {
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
   * The file read: of a version, where the setting names a file; of an external resource, the file the code was made from.
   **/
  public OperatorRead _file(String _file) {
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
   * For code made from an external resource: the function or the class in the file.
   **/
  public OperatorRead symbol(String symbol) {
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
   * For an external resource: the commit its code was read at.
   **/
  public OperatorRead revision(String revision) {
    this.revision = revision;
    return this;
  }

  
  @JsonProperty("revision")
  public String getRevision() {
    return revision;
  }

  @JsonProperty("revision")
  public void setRevision(String revision) {
    this.revision = revision;
  }

  /**
   * For a result the workflow makes: the operation that makes it, by its id.
   **/
  public OperatorRead operation(String operation) {
    this.operation = operation;
    return this;
  }

  
  @JsonProperty("operation")
  public String getOperation() {
    return operation;
  }

  @JsonProperty("operation")
  public void setOperation(String operation) {
    this.operation = operation;
  }

  /**
   * What made the rows read. Of a result the workflow makes: the operation that makes it, in this execution or in the earlier one whose kept result this one reused. Of a version of a result a workflow keeps: the operation of the execution that made the version, while that execution is there.
   **/
  public OperatorRead madeBy(OperatorExecutionRef madeBy) {
    this.madeBy = madeBy;
    return this;
  }

  
  @JsonProperty("madeBy")
  public OperatorExecutionRef getMadeBy() {
    return madeBy;
  }

  @JsonProperty("madeBy")
  public void setMadeBy(OperatorExecutionRef madeBy) {
    this.madeBy = madeBy;
  }


  @Override
  public boolean equals(Object o) {
    if (this == o) {
      return true;
    }
    if (o == null || getClass() != o.getClass()) {
      return false;
    }
    OperatorRead operatorRead = (OperatorRead) o;
    return Objects.equals(this.port, operatorRead.port) &&
        Objects.equals(this.node, operatorRead.node) &&
        Objects.equals(this.rid, operatorRead.rid) &&
        Objects.equals(this.kind, operatorRead.kind) &&
        Objects.equals(this.name, operatorRead.name) &&
        Objects.equals(this.vno, operatorRead.vno) &&
        Objects.equals(this._file, operatorRead._file) &&
        Objects.equals(this.symbol, operatorRead.symbol) &&
        Objects.equals(this.revision, operatorRead.revision) &&
        Objects.equals(this.operation, operatorRead.operation) &&
        Objects.equals(this.madeBy, operatorRead.madeBy);
  }

  @Override
  public int hashCode() {
    return Objects.hash(port, node, rid, kind, name, vno, _file, symbol, revision, operation, madeBy);
  }

  @Override
  public String toString() {
    StringBuilder sb = new StringBuilder();
    sb.append("class OperatorRead {\n");
    
    sb.append("    port: ").append(toIndentedString(port)).append("\n");
    sb.append("    node: ").append(toIndentedString(node)).append("\n");
    sb.append("    rid: ").append(toIndentedString(rid)).append("\n");
    sb.append("    kind: ").append(toIndentedString(kind)).append("\n");
    sb.append("    name: ").append(toIndentedString(name)).append("\n");
    sb.append("    vno: ").append(toIndentedString(vno)).append("\n");
    sb.append("    _file: ").append(toIndentedString(_file)).append("\n");
    sb.append("    symbol: ").append(toIndentedString(symbol)).append("\n");
    sb.append("    revision: ").append(toIndentedString(revision)).append("\n");
    sb.append("    operation: ").append(toIndentedString(operation)).append("\n");
    sb.append("    madeBy: ").append(toIndentedString(madeBy)).append("\n");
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
