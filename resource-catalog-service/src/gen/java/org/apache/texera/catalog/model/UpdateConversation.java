// Generated from the Texera API contract (api/) by openapi-generator. Do not edit.
package org.apache.texera.catalog.model;


import java.util.Objects;
import com.fasterxml.jackson.annotation.JsonProperty;
import com.fasterxml.jackson.annotation.JsonCreator;
import com.fasterxml.jackson.annotation.JsonValue;
import com.fasterxml.jackson.annotation.JsonTypeName;

/**
 * What of a conversation to change. A field that is left out stays as it is.
 **/

@JsonTypeName("UpdateConversation")

public class UpdateConversation   {
  private String name;
  private String description;
  private Boolean isPublic;
  private Integer workflow;

  public UpdateConversation() {
  }

  /**
   **/
  public UpdateConversation name(String name) {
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
   **/
  public UpdateConversation description(String description) {
    this.description = description;
    return this;
  }

  
  @JsonProperty("description")
  public String getDescription() {
    return description;
  }

  @JsonProperty("description")
  public void setDescription(String description) {
    this.description = description;
  }

  /**
   * Whether every signed-in user may read the conversation.
   **/
  public UpdateConversation isPublic(Boolean isPublic) {
    this.isPublic = isPublic;
    return this;
  }

  
  @JsonProperty("isPublic")
  public Boolean getIsPublic() {
    return isPublic;
  }

  @JsonProperty("isPublic")
  public void setIsPublic(Boolean isPublic) {
    this.isPublic = isPublic;
  }

  /**
   * The rid of the workflow the conversation is about. A conversation is put on a session only when it is started there.
   **/
  public UpdateConversation workflow(Integer workflow) {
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
    UpdateConversation updateConversation = (UpdateConversation) o;
    return Objects.equals(this.name, updateConversation.name) &&
        Objects.equals(this.description, updateConversation.description) &&
        Objects.equals(this.isPublic, updateConversation.isPublic) &&
        Objects.equals(this.workflow, updateConversation.workflow);
  }

  @Override
  public int hashCode() {
    return Objects.hash(name, description, isPublic, workflow);
  }

  @Override
  public String toString() {
    StringBuilder sb = new StringBuilder();
    sb.append("class UpdateConversation {\n");
    
    sb.append("    name: ").append(toIndentedString(name)).append("\n");
    sb.append("    description: ").append(toIndentedString(description)).append("\n");
    sb.append("    isPublic: ").append(toIndentedString(isPublic)).append("\n");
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
