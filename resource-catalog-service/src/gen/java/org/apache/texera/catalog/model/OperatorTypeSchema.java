// Generated from the Texera API contract (api/) by openapi-generator. Do not edit.
package org.apache.texera.catalog.model;

import java.util.ArrayList;
import java.util.Arrays;
import java.util.HashMap;
import java.util.List;
import java.util.Map;

import java.util.Objects;
import com.fasterxml.jackson.annotation.JsonProperty;
import com.fasterxml.jackson.annotation.JsonCreator;
import com.fasterxml.jackson.annotation.JsonValue;
import com.fasterxml.jackson.annotation.JsonTypeName;

/**
 * The settings and the ports of an operator type.
 **/

@JsonTypeName("OperatorTypeSchema")

public class OperatorTypeSchema   {
  private String operatorType;
  private String description;
  private Map<String, Object> settings;
  private List<String> required;
  private Map<String, String> ports;

  public OperatorTypeSchema() {
  }

  @JsonCreator
  public OperatorTypeSchema(
    @JsonProperty(required = true, value = "operatorType") String operatorType,
    @JsonProperty(required = true, value = "description") String description,
    @JsonProperty(required = true, value = "settings") Map<String, Object> settings,
    @JsonProperty(required = true, value = "required") List<String> required,
    @JsonProperty(required = true, value = "ports") Map<String, String> ports
  ) {
    this.operatorType = operatorType;
    this.description = description;
    this.settings = settings;
    this.required = required;
    this.ports = ports;
  }

  /**
   * The type, as an operation names it.
   **/
  public OperatorTypeSchema operatorType(String operatorType) {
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
   * What an operation of the type does.
   **/
  public OperatorTypeSchema description(String description) {
    this.description = description;
    return this;
  }

  
  @JsonProperty(required = true, value = "description")
  public String getDescription() {
    return description;
  }

  @JsonProperty(required = true, value = "description")
  public void setDescription(String description) {
    this.description = description;
  }

  /**
   * Its settings by their keys, each with its JSON schema: its type, its allowed values and its default. A setting that a version is read into is among the ports instead.
   **/
  public OperatorTypeSchema settings(Map<String, Object> settings) {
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

  public OperatorTypeSchema putSettingsItem(String key, Object settingsItem) {
    if (this.settings == null) {
      this.settings = new HashMap<>();
    }

    this.settings.put(key, settingsItem);
    return this;
  }

  public OperatorTypeSchema removeSettingsItem(String key) {
    if (this.settings != null) {
      this.settings.remove(key);
    }

    return this;
  }
  /**
   * The keys of the settings it cannot do without.
   **/
  public OperatorTypeSchema required(List<String> required) {
    this.required = required;
    return this;
  }

  
  @JsonProperty(required = true, value = "required")
  public List<String> getRequired() {
    return required;
  }

  @JsonProperty(required = true, value = "required")
  public void setRequired(List<String> required) {
    this.required = required;
  }

  public OperatorTypeSchema addRequiredItem(String requiredItem) {
    if (this.required == null) {
      this.required = new ArrayList<>();
    }

    this.required.add(requiredItem);
    return this;
  }

  public OperatorTypeSchema removeRequiredItem(String requiredItem) {
    if (requiredItem != null && this.required != null) {
      this.required.remove(requiredItem);
    }

    return this;
  }
  /**
   * The ports that reads go into, each with what it reads.
   **/
  public OperatorTypeSchema ports(Map<String, String> ports) {
    this.ports = ports;
    return this;
  }

  
  @JsonProperty(required = true, value = "ports")
  public Map<String, String> getPorts() {
    return ports;
  }

  @JsonProperty(required = true, value = "ports")
  public void setPorts(Map<String, String> ports) {
    this.ports = ports;
  }

  public OperatorTypeSchema putPortsItem(String key, String portsItem) {
    if (this.ports == null) {
      this.ports = new HashMap<>();
    }

    this.ports.put(key, portsItem);
    return this;
  }

  public OperatorTypeSchema removePortsItem(String key) {
    if (this.ports != null) {
      this.ports.remove(key);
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
    OperatorTypeSchema operatorTypeSchema = (OperatorTypeSchema) o;
    return Objects.equals(this.operatorType, operatorTypeSchema.operatorType) &&
        Objects.equals(this.description, operatorTypeSchema.description) &&
        Objects.equals(this.settings, operatorTypeSchema.settings) &&
        Objects.equals(this.required, operatorTypeSchema.required) &&
        Objects.equals(this.ports, operatorTypeSchema.ports);
  }

  @Override
  public int hashCode() {
    return Objects.hash(operatorType, description, settings, required, ports);
  }

  @Override
  public String toString() {
    StringBuilder sb = new StringBuilder();
    sb.append("class OperatorTypeSchema {\n");
    
    sb.append("    operatorType: ").append(toIndentedString(operatorType)).append("\n");
    sb.append("    description: ").append(toIndentedString(description)).append("\n");
    sb.append("    settings: ").append(toIndentedString(settings)).append("\n");
    sb.append("    required: ").append(toIndentedString(required)).append("\n");
    sb.append("    ports: ").append(toIndentedString(ports)).append("\n");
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
