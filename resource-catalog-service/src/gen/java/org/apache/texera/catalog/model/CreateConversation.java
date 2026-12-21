// Generated from the Texera API contract (api/) by openapi-generator. Do not edit.
package org.apache.texera.catalog.model;


import java.util.Objects;
import com.fasterxml.jackson.annotation.JsonProperty;
import com.fasterxml.jackson.annotation.JsonCreator;
import com.fasterxml.jackson.annotation.JsonValue;
import com.fasterxml.jackson.annotation.JsonTypeName;

/**
 * A conversation to start.
 **/

@JsonTypeName("CreateConversation")

public class CreateConversation   {
  private String name;
  private String modelType;
  private Integer workflow;

  public CreateConversation() {
  }

  @JsonCreator
  public CreateConversation(
    @JsonProperty(required = true, value = "modelType") String modelType
  ) {
    this.modelType = modelType;
  }

  /**
   * What to call it. Left out, the service names it.
   **/
  public CreateConversation name(String name) {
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
   * The model that answers in the conversation, as the deployment names it.
   **/
  public CreateConversation modelType(String modelType) {
    this.modelType = modelType;
    return this;
  }

  
  @JsonProperty(required = true, value = "modelType")
  public String getModelType() {
    return modelType;
  }

  @JsonProperty(required = true, value = "modelType")
  public void setModelType(String modelType) {
    this.modelType = modelType;
  }

  /**
   * The rid of the workflow the conversation is about, when it starts with one; or of the session it is started in, whose draft it works on. A conversation started in a session is made in it: whoever the session is shared with reaches it, and so does what its agent makes.
   **/
  public CreateConversation workflow(Integer workflow) {
    this.workflow = workflow;
    return this;
  }

  
  @JsonProperty("workflow")
  public Integer getWorkflow() {
    return workflow;
  }

  @JsonProperty("workflow")
  public void setWorkflow(Integer workflow) {
    this.workflow = workflow;
  }


  @Override
  public boolean equals(Object o) {
    if (this == o) {
      return true;
    }
    if (o == null || getClass() != o.getClass()) {
      return false;
    }
    CreateConversation createConversation = (CreateConversation) o;
    return Objects.equals(this.name, createConversation.name) &&
        Objects.equals(this.modelType, createConversation.modelType) &&
        Objects.equals(this.workflow, createConversation.workflow);
  }

  @Override
  public int hashCode() {
    return Objects.hash(name, modelType, workflow);
  }

  @Override
  public String toString() {
    StringBuilder sb = new StringBuilder();
    sb.append("class CreateConversation {\n");
    
    sb.append("    name: ").append(toIndentedString(name)).append("\n");
    sb.append("    modelType: ").append(toIndentedString(modelType)).append("\n");
    sb.append("    workflow: ").append(toIndentedString(workflow)).append("\n");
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
