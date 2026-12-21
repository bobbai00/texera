// Generated from the Texera API contract (api/) by openapi-generator. Do not edit.
package org.apache.texera.common.compiler.workflow;


import java.util.Objects;
import com.fasterxml.jackson.annotation.JsonProperty;
import com.fasterxml.jackson.annotation.JsonCreator;
import com.fasterxml.jackson.annotation.JsonValue;
import com.fasterxml.jackson.annotation.JsonTypeName;

/**
 * One data port of an operation, as its operator type describes it.
 **/

@JsonTypeName("Port")

public class Port   {
  private String portID;
  private String displayName;
  private Boolean disallowMultiInputs;
  private Boolean isDynamicPort;

  public Port() {
  }

  @JsonCreator
  public Port(
    @JsonProperty(required = true, value = "portID") String portID
  ) {
    this.portID = portID;
  }

  /**
   * Its side and its place on that side: input-0, output-1.
   **/
  public Port portID(String portID) {
    this.portID = portID;
    return this;
  }

  
  @JsonProperty(required = true, value = "portID")
  public String getPortID() {
    return portID;
  }

  @JsonProperty(required = true, value = "portID")
  public void setPortID(String portID) {
    this.portID = portID;
  }

  /**
   * What the operator type calls it.
   **/
  public Port displayName(String displayName) {
    this.displayName = displayName;
    return this;
  }

  
  @JsonProperty("displayName")
  public String getDisplayName() {
    return displayName;
  }

  @JsonProperty("displayName")
  public void setDisplayName(String displayName) {
    this.displayName = displayName;
  }

  /**
   * Whether an input port reads one result at most.
   **/
  public Port disallowMultiInputs(Boolean disallowMultiInputs) {
    this.disallowMultiInputs = disallowMultiInputs;
    return this;
  }

  
  @JsonProperty("disallowMultiInputs")
  public Boolean getDisallowMultiInputs() {
    return disallowMultiInputs;
  }

  @JsonProperty("disallowMultiInputs")
  public void setDisallowMultiInputs(Boolean disallowMultiInputs) {
    this.disallowMultiInputs = disallowMultiInputs;
  }

  /**
   * Whether the port was added to an operation whose operator type allows more.
   **/
  public Port isDynamicPort(Boolean isDynamicPort) {
    this.isDynamicPort = isDynamicPort;
    return this;
  }

  
  @JsonProperty("isDynamicPort")
  public Boolean getIsDynamicPort() {
    return isDynamicPort;
  }

  @JsonProperty("isDynamicPort")
  public void setIsDynamicPort(Boolean isDynamicPort) {
    this.isDynamicPort = isDynamicPort;
  }


  @Override
  public boolean equals(Object o) {
    if (this == o) {
      return true;
    }
    if (o == null || getClass() != o.getClass()) {
      return false;
    }
    Port port = (Port) o;
    return Objects.equals(this.portID, port.portID) &&
        Objects.equals(this.displayName, port.displayName) &&
        Objects.equals(this.disallowMultiInputs, port.disallowMultiInputs) &&
        Objects.equals(this.isDynamicPort, port.isDynamicPort);
  }

  @Override
  public int hashCode() {
    return Objects.hash(portID, displayName, disallowMultiInputs, isDynamicPort);
  }

  @Override
  public String toString() {
    StringBuilder sb = new StringBuilder();
    sb.append("class Port {\n");
    
    sb.append("    portID: ").append(toIndentedString(portID)).append("\n");
    sb.append("    displayName: ").append(toIndentedString(displayName)).append("\n");
    sb.append("    disallowMultiInputs: ").append(toIndentedString(disallowMultiInputs)).append("\n");
    sb.append("    isDynamicPort: ").append(toIndentedString(isDynamicPort)).append("\n");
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
