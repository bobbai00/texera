// Generated from the Texera API contract (api/) by openapi-generator. Do not edit.
package org.apache.texera.catalog.model;

import java.time.OffsetDateTime;
import org.apache.texera.catalog.model.AccessLevel;
import org.apache.texera.catalog.model.Resource;
import org.apache.texera.catalog.model.ResourceKind;
import org.apache.texera.catalog.model.ResourceRef;
import org.apache.texera.catalog.model.UserRef;

import java.util.Objects;
import com.fasterxml.jackson.annotation.JsonProperty;
import com.fasterxml.jackson.annotation.JsonCreator;
import com.fasterxml.jackson.annotation.JsonValue;
import com.fasterxml.jackson.annotation.JsonTypeName;



@JsonTypeName("Conversation")

public class Conversation extends Resource  {
  private String modelType;
  private ResourceRef workflow;
  private OffsetDateTime lastMessageTime;
  private Integer messageCount;

  public Conversation() {
  }

  @JsonCreator
  public Conversation(
    @JsonProperty(required = true, value = "modelType") String modelType,
    @JsonProperty(required = true, value = "messageCount") Integer messageCount,
    @JsonProperty(required = true, value = "rid") Integer rid,
    @JsonProperty(required = true, value = "kind") ResourceKind kind,
    @JsonProperty(required = true, value = "name") String name,
    @JsonProperty(required = true, value = "creationTime") OffsetDateTime creationTime,
    @JsonProperty(required = true, value = "owner") UserRef owner,
    @JsonProperty(required = true, value = "isPublic") Boolean isPublic,
    @JsonProperty(required = true, value = "accessLevel") AccessLevel accessLevel
  ) {
    super(
      rid,
      kind,
      name,
      creationTime,
      owner,
      isPublic,
      accessLevel
    );
    this.modelType = modelType;
    this.messageCount = messageCount;
  }

  /**
   * The model that answers in the conversation, as the deployment names it.
   **/
  public Conversation modelType(String modelType) {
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
   * The workflow the conversation is about, once it has one.
   **/
  public Conversation workflow(ResourceRef workflow) {
    this.workflow = workflow;
    return this;
  }

  
  @JsonProperty("workflow")
  public ResourceRef getWorkflow() {
    return workflow;
  }

  @JsonProperty("workflow")
  public void setWorkflow(ResourceRef workflow) {
    this.workflow = workflow;
  }

  /**
   * When its last message was appended. Absent while it holds none.
   **/
  public Conversation lastMessageTime(OffsetDateTime lastMessageTime) {
    this.lastMessageTime = lastMessageTime;
    return this;
  }

  
  @JsonProperty("lastMessageTime")
  public OffsetDateTime getLastMessageTime() {
    return lastMessageTime;
  }

  @JsonProperty("lastMessageTime")
  public void setLastMessageTime(OffsetDateTime lastMessageTime) {
    this.lastMessageTime = lastMessageTime;
  }

  /**
   * How many messages it holds.
   **/
  public Conversation messageCount(Integer messageCount) {
    this.messageCount = messageCount;
    return this;
  }

  
  @JsonProperty(required = true, value = "messageCount")
  public Integer getMessageCount() {
    return messageCount;
  }

  @JsonProperty(required = true, value = "messageCount")
  public void setMessageCount(Integer messageCount) {
    this.messageCount = messageCount;
  }


  @Override
  public boolean equals(Object o) {
    if (this == o) {
      return true;
    }
    if (o == null || getClass() != o.getClass()) {
      return false;
    }
    Conversation conversation = (Conversation) o;
    return Objects.equals(this.modelType, conversation.modelType) &&
        Objects.equals(this.workflow, conversation.workflow) &&
        Objects.equals(this.lastMessageTime, conversation.lastMessageTime) &&
        Objects.equals(this.messageCount, conversation.messageCount) &&
        super.equals(o);
  }

  @Override
  public int hashCode() {
    return Objects.hash(modelType, workflow, lastMessageTime, messageCount, super.hashCode());
  }

  @Override
  public String toString() {
    StringBuilder sb = new StringBuilder();
    sb.append("class Conversation {\n");
    sb.append("    ").append(toIndentedString(super.toString())).append("\n");
    sb.append("    modelType: ").append(toIndentedString(modelType)).append("\n");
    sb.append("    workflow: ").append(toIndentedString(workflow)).append("\n");
    sb.append("    lastMessageTime: ").append(toIndentedString(lastMessageTime)).append("\n");
    sb.append("    messageCount: ").append(toIndentedString(messageCount)).append("\n");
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
