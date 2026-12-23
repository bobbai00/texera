// Generated from the Texera API contract (api/) by openapi-generator. Do not edit.
package org.apache.texera.catalog.model;

import java.util.HashMap;
import java.util.List;
import java.util.Map;
import org.apache.texera.catalog.model.OperationRead;

import java.util.Objects;
import com.fasterxml.jackson.annotation.JsonProperty;
import com.fasterxml.jackson.annotation.JsonCreator;
import com.fasterxml.jackson.annotation.JsonValue;
import com.fasterxml.jackson.annotation.JsonTypeName;

/**
 * An operation to write in a batch: a new one, or a change to one the workflow has.
 **/

@JsonTypeName("WrittenOperation")

public class WrittenOperation   {
  private String id;
  private String operatorType;
  private String name;
  private Map<String, Object> settings;
  private Map<String, List<OperationRead>> reads;

  public WrittenOperation() {
  }

  @JsonCreator
  public WrittenOperation(
    @JsonProperty(required = true, value = "id") String id
  ) {
    this.id = id;
  }

  /**
   * An operation the workflow has: its id. A new one: a name for it in this batch that nothing on the workflow has, such as new1. Other operations of the batch read it by that name. The name holds in this batch alone: the answer gives the id that a later batch reads or changes it by.
   **/
  public WrittenOperation id(String id) {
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
   * The operator type of a new operation, such as CSVFileScan: an entry with one adds an operation. Left out for an operation the workflow has, which keeps its type.
   **/
  public WrittenOperation operatorType(String operatorType) {
    this.operatorType = operatorType;
    return this;
  }

  
  @JsonProperty("operatorType")
  public String getOperatorType() {
    return operatorType;
  }

  @JsonProperty("operatorType")
  public void setOperatorType(String operatorType) {
    this.operatorType = operatorType;
  }

  /**
   * What the operation does, in at most five words: its name on the canvas. Give one for a new operation.
   **/
  public WrittenOperation name(String name) {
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
   * Its settings, as get_operator_schemas describes them. For an operation the workflow has, only those to change: the others stay as they are, and null clears one. Never a path: a version, or a file of one, is read into a port instead.
   **/
  public WrittenOperation settings(Map<String, Object> settings) {
    this.settings = settings;
    return this;
  }

  
  @JsonProperty("settings")
  public Map<String, Object> getSettings() {
    return settings;
  }

  @JsonProperty("settings")
  public void setSettings(Map<String, Object> settings) {
    this.settings = settings;
  }

  public WrittenOperation putSettingsItem(String key, Object settingsItem) {
    if (this.settings == null) {
      this.settings = new HashMap<>();
    }

    this.settings.put(key, settingsItem);
    return this;
  }

  public WrittenOperation removeSettingsItem(String key) {
    if (this.settings != null) {
      this.settings.remove(key);
    }

    return this;
  }
  /**
   * What it reads, by port, in place of what it read there. An empty list reads nothing there, and a port left out keeps its reads. A data port reads results: {\&quot;input-0\&quot;: [{\&quot;result\&quot;: \&quot;new1\&quot;}]}. &#x60;setting:fileName&#x60; reads the file that a scan loads: {\&quot;setting:fileName\&quot;: [{\&quot;rid\&quot;: 12, \&quot;vno\&quot;: 3, \&quot;file\&quot;: \&quot;sales.csv\&quot;}]}. &#x60;setting:datasetVersionPath&#x60; reads a whole version, and so does &#x60;parameter:&lt;name&gt;&#x60;, a UDF&#39;s parameter that takes one: [{\&quot;rid\&quot;: 12, \&quot;vno\&quot;: 3}]. &#x60;code&#x60; reads the files of an external resource whose work the operation does: [{\&quot;rid\&quot;: 40, \&quot;file\&quot;: \&quot;src/fit.py\&quot;, \&quot;symbol\&quot;: \&quot;fit\&quot;}]. A port reads each thing once.
   **/
  public WrittenOperation reads(Map<String, List<OperationRead>> reads) {
    this.reads = reads;
    return this;
  }

  
  @JsonProperty("reads")
  public Map<String, List<OperationRead>> getReads() {
    return reads;
  }

  @JsonProperty("reads")
  public void setReads(Map<String, List<OperationRead>> reads) {
    this.reads = reads;
  }

  public WrittenOperation putReadsItem(String key, List<OperationRead> readsItem) {
    if (this.reads == null) {
      this.reads = new HashMap<>();
    }

    this.reads.put(key, readsItem);
    return this;
  }

  public WrittenOperation removeReadsItem(String key) {
    if (this.reads != null) {
      this.reads.remove(key);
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
    WrittenOperation writtenOperation = (WrittenOperation) o;
    return Objects.equals(this.id, writtenOperation.id) &&
        Objects.equals(this.operatorType, writtenOperation.operatorType) &&
        Objects.equals(this.name, writtenOperation.name) &&
        Objects.equals(this.settings, writtenOperation.settings) &&
        Objects.equals(this.reads, writtenOperation.reads);
  }

  @Override
  public int hashCode() {
    return Objects.hash(id, operatorType, name, settings, reads);
  }

  @Override
  public String toString() {
    StringBuilder sb = new StringBuilder();
    sb.append("class WrittenOperation {\n");
    
    sb.append("    id: ").append(toIndentedString(id)).append("\n");
    sb.append("    operatorType: ").append(toIndentedString(operatorType)).append("\n");
    sb.append("    name: ").append(toIndentedString(name)).append("\n");
    sb.append("    settings: ").append(toIndentedString(settings)).append("\n");
    sb.append("    reads: ").append(toIndentedString(reads)).append("\n");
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
