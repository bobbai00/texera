// Generated from the Texera API contract (api/) by openapi-generator. Do not edit.
package org.apache.texera.catalog.model;

import org.apache.texera.catalog.model.Message;

import java.util.Objects;
import com.fasterxml.jackson.annotation.JsonProperty;
import com.fasterxml.jackson.annotation.JsonCreator;
import com.fasterxml.jackson.annotation.JsonValue;
import com.fasterxml.jackson.annotation.JsonTypeName;

/**
 * The chat message an execution answers: the agent asked for the execution in a chat, for the person who sent the message.
 **/

@JsonTypeName("ExecutionMessage")

public class ExecutionMessage   {
  private Integer conversation;
  private Integer seq;
  private Message message;

  public ExecutionMessage() {
  }

  @JsonCreator
  public ExecutionMessage(
    @JsonProperty(required = true, value = "conversation") Integer conversation,
    @JsonProperty(required = true, value = "seq") Integer seq
  ) {
    this.conversation = conversation;
    this.seq = seq;
  }

  /**
   * The chat.
   **/
  public ExecutionMessage conversation(Integer conversation) {
    this.conversation = conversation;
    return this;
  }

  
  @JsonProperty(required = true, value = "conversation")
  public Integer getConversation() {
    return conversation;
  }

  @JsonProperty(required = true, value = "conversation")
  public void setConversation(Integer conversation) {
    this.conversation = conversation;
  }

  /**
   * The message&#39;s place in the chat, starting at 1.
   **/
  public ExecutionMessage seq(Integer seq) {
    this.seq = seq;
    return this;
  }

  
  @JsonProperty(required = true, value = "seq")
  public Integer getSeq() {
    return seq;
  }

  @JsonProperty(required = true, value = "seq")
  public void setSeq(Integer seq) {
    this.seq = seq;
  }

  /**
   * The message itself, for a caller who may read the chat.
   **/
  public ExecutionMessage message(Message message) {
    this.message = message;
    return this;
  }

  
  @JsonProperty("message")
  public Message getMessage() {
    return message;
  }

  @JsonProperty("message")
  public void setMessage(Message message) {
    this.message = message;
  }


  @Override
  public boolean equals(Object o) {
    if (this == o) {
      return true;
    }
    if (o == null || getClass() != o.getClass()) {
      return false;
    }
    ExecutionMessage executionMessage = (ExecutionMessage) o;
    return Objects.equals(this.conversation, executionMessage.conversation) &&
        Objects.equals(this.seq, executionMessage.seq) &&
        Objects.equals(this.message, executionMessage.message);
  }

  @Override
  public int hashCode() {
    return Objects.hash(conversation, seq, message);
  }

  @Override
  public String toString() {
    StringBuilder sb = new StringBuilder();
    sb.append("class ExecutionMessage {\n");
    
    sb.append("    conversation: ").append(toIndentedString(conversation)).append("\n");
    sb.append("    seq: ").append(toIndentedString(seq)).append("\n");
    sb.append("    message: ").append(toIndentedString(message)).append("\n");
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
