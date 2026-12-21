// Generated from the Texera API contract (api/) by openapi-generator. Do not edit.
package org.apache.texera.common.compiler.workflow;

import java.util.ArrayList;
import java.util.Arrays;
import java.util.HashMap;
import java.util.List;
import java.util.Map;
import org.apache.texera.common.compiler.workflow.Point;
import org.apache.texera.common.compiler.workflow.Port;

import java.util.Objects;
import com.fasterxml.jackson.annotation.JsonProperty;
import com.fasterxml.jackson.annotation.JsonCreator;
import com.fasterxml.jackson.annotation.JsonValue;
import com.fasterxml.jackson.annotation.JsonTypeName;

/**
 * An operation: an operator, with its settings and its code, which makes results from what it reads.
 **/

@JsonTypeName("OperationNode")

public class OperationNode   {
  private String id;
  private String operatorType;
  private String operatorVersion;
  private String name;
  private Map<String, Object> settings = new HashMap<>();
  private List<Port> inputPorts = new ArrayList<>();
  private List<Port> outputPorts = new ArrayList<>();
  private Boolean disabled;
  private Point position;

  public OperationNode() {
  }

  @JsonCreator
  public OperationNode(
    @JsonProperty(required = true, value = "id") String id,
    @JsonProperty(required = true, value = "operatorType") String operatorType,
    @JsonProperty(required = true, value = "operatorVersion") String operatorVersion,
    @JsonProperty(required = true, value = "settings") Map<String, Object> settings,
    @JsonProperty(required = true, value = "inputPorts") List<Port> inputPorts,
    @JsonProperty(required = true, value = "outputPorts") List<Port> outputPorts,
    @JsonProperty(required = true, value = "position") Point position
  ) {
    this.id = id;
    this.operatorType = operatorType;
    this.operatorVersion = operatorVersion;
    this.settings = settings;
    this.inputPorts = inputPorts;
    this.outputPorts = outputPorts;
    this.position = position;
  }

  /**
   * Its id on the workflow, which is also its operator&#39;s id in an execution.
   **/
  public OperationNode id(String id) {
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
   **/
  public OperationNode operatorType(String operatorType) {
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
   **/
  public OperationNode operatorVersion(String operatorVersion) {
    this.operatorVersion = operatorVersion;
    return this;
  }

  
  @JsonProperty(required = true, value = "operatorVersion")
  public String getOperatorVersion() {
    return operatorVersion;
  }

  @JsonProperty(required = true, value = "operatorVersion")
  public void setOperatorVersion(String operatorVersion) {
    this.operatorVersion = operatorVersion;
  }

  /**
   * The name it goes by on the workflow. Left out, its operator type&#39;s name.
   **/
  public OperationNode name(String name) {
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
   * The values of its operator type&#39;s settings, as the type&#39;s schema describes them. A setting that is a port takes its value from the read into that port instead.
   **/
  public OperationNode settings(Map<String, Object> settings) {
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

  public OperationNode putSettingsItem(String key, Object settingsItem) {
    if (this.settings == null) {
      this.settings = new HashMap<>();
    }

    this.settings.put(key, settingsItem);
    return this;
  }

  public OperationNode removeSettingsItem(String key) {
    if (this.settings != null) {
      this.settings.remove(key);
    }

    return this;
  }
  /**
   * Its input data ports, which read results, in their order.
   **/
  public OperationNode inputPorts(List<Port> inputPorts) {
    this.inputPorts = inputPorts;
    return this;
  }

  
  @JsonProperty(required = true, value = "inputPorts")
  public List<Port> getInputPorts() {
    return inputPorts;
  }

  @JsonProperty(required = true, value = "inputPorts")
  public void setInputPorts(List<Port> inputPorts) {
    this.inputPorts = inputPorts;
  }

  public OperationNode addInputPortsItem(Port inputPortsItem) {
    if (this.inputPorts == null) {
      this.inputPorts = new ArrayList<>();
    }

    this.inputPorts.add(inputPortsItem);
    return this;
  }

  public OperationNode removeInputPortsItem(Port inputPortsItem) {
    if (inputPortsItem != null && this.inputPorts != null) {
      this.inputPorts.remove(inputPortsItem);
    }

    return this;
  }
  /**
   * Its output ports, in their order: each makes one result.
   **/
  public OperationNode outputPorts(List<Port> outputPorts) {
    this.outputPorts = outputPorts;
    return this;
  }

  
  @JsonProperty(required = true, value = "outputPorts")
  public List<Port> getOutputPorts() {
    return outputPorts;
  }

  @JsonProperty(required = true, value = "outputPorts")
  public void setOutputPorts(List<Port> outputPorts) {
    this.outputPorts = outputPorts;
  }

  public OperationNode addOutputPortsItem(Port outputPortsItem) {
    if (this.outputPorts == null) {
      this.outputPorts = new ArrayList<>();
    }

    this.outputPorts.add(outputPortsItem);
    return this;
  }

  public OperationNode removeOutputPortsItem(Port outputPortsItem) {
    if (outputPortsItem != null && this.outputPorts != null) {
      this.outputPorts.remove(outputPortsItem);
    }

    return this;
  }
  /**
   * Whether executions leave it out. It stays on the workflow, and so do its results.
   **/
  public OperationNode disabled(Boolean disabled) {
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
   **/
  public OperationNode position(Point position) {
    this.position = position;
    return this;
  }

  
  @JsonProperty(required = true, value = "position")
  public Point getPosition() {
    return position;
  }

  @JsonProperty(required = true, value = "position")
  public void setPosition(Point position) {
    this.position = position;
  }


  @Override
  public boolean equals(Object o) {
    if (this == o) {
      return true;
    }
    if (o == null || getClass() != o.getClass()) {
      return false;
    }
    OperationNode operationNode = (OperationNode) o;
    return Objects.equals(this.id, operationNode.id) &&
        Objects.equals(this.operatorType, operationNode.operatorType) &&
        Objects.equals(this.operatorVersion, operationNode.operatorVersion) &&
        Objects.equals(this.name, operationNode.name) &&
        Objects.equals(this.settings, operationNode.settings) &&
        Objects.equals(this.inputPorts, operationNode.inputPorts) &&
        Objects.equals(this.outputPorts, operationNode.outputPorts) &&
        Objects.equals(this.disabled, operationNode.disabled) &&
        Objects.equals(this.position, operationNode.position);
  }

  @Override
  public int hashCode() {
    return Objects.hash(id, operatorType, operatorVersion, name, settings, inputPorts, outputPorts, disabled, position);
  }

  @Override
  public String toString() {
    StringBuilder sb = new StringBuilder();
    sb.append("class OperationNode {\n");
    
    sb.append("    id: ").append(toIndentedString(id)).append("\n");
    sb.append("    operatorType: ").append(toIndentedString(operatorType)).append("\n");
    sb.append("    operatorVersion: ").append(toIndentedString(operatorVersion)).append("\n");
    sb.append("    name: ").append(toIndentedString(name)).append("\n");
    sb.append("    settings: ").append(toIndentedString(settings)).append("\n");
    sb.append("    inputPorts: ").append(toIndentedString(inputPorts)).append("\n");
    sb.append("    outputPorts: ").append(toIndentedString(outputPorts)).append("\n");
    sb.append("    disabled: ").append(toIndentedString(disabled)).append("\n");
    sb.append("    position: ").append(toIndentedString(position)).append("\n");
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
