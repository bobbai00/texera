// Generated from the Texera API contract (api/) by openapi-generator. Do not edit.
package org.apache.texera.catalog.model;

import java.util.ArrayList;
import java.util.Arrays;
import java.util.List;
import org.apache.texera.catalog.model.NewMessage;

import java.util.Objects;
import com.fasterxml.jackson.annotation.JsonProperty;
import com.fasterxml.jackson.annotation.JsonCreator;
import com.fasterxml.jackson.annotation.JsonValue;
import com.fasterxml.jackson.annotation.JsonTypeName;

/**
 * Messages to append to a conversation, in their order.
 **/

@JsonTypeName("AppendMessages")

public class AppendMessages   {
  private List<NewMessage> messages = new ArrayList<>();
  private Integer expectedLastSeq;

  public AppendMessages() {
  }

  @JsonCreator
  public AppendMessages(
    @JsonProperty(required = true, value = "messages") List<NewMessage> messages
  ) {
    this.messages = messages;
  }

  /**
   **/
  public AppendMessages messages(List<NewMessage> messages) {
    this.messages = messages;
    return this;
  }

  
  @JsonProperty(required = true, value = "messages")
  public List<NewMessage> getMessages() {
    return messages;
  }

  @JsonProperty(required = true, value = "messages")
  public void setMessages(List<NewMessage> messages) {
    this.messages = messages;
  }

  public AppendMessages addMessagesItem(NewMessage messagesItem) {
    if (this.messages == null) {
      this.messages = new ArrayList<>();
    }

    this.messages.add(messagesItem);
    return this;
  }

  public AppendMessages removeMessagesItem(NewMessage messagesItem) {
    if (messagesItem != null && this.messages != null) {
      this.messages.remove(messagesItem);
    }

    return this;
  }
  /**
   * The seq of the last message the caller knows of, 0 for none. When given, the messages are appended only if it is still the conversation&#39;s last, and refused otherwise.
   **/
  public AppendMessages expectedLastSeq(Integer expectedLastSeq) {
    this.expectedLastSeq = expectedLastSeq;
    return this;
  }

  
  @JsonProperty("expectedLastSeq")
  public Integer getExpectedLastSeq() {
    return expectedLastSeq;
  }

  @JsonProperty("expectedLastSeq")
  public void setExpectedLastSeq(Integer expectedLastSeq) {
    this.expectedLastSeq = expectedLastSeq;
  }


  @Override
  public boolean equals(Object o) {
    if (this == o) {
      return true;
    }
    if (o == null || getClass() != o.getClass()) {
      return false;
    }
    AppendMessages appendMessages = (AppendMessages) o;
    return Objects.equals(this.messages, appendMessages.messages) &&
        Objects.equals(this.expectedLastSeq, appendMessages.expectedLastSeq);
  }

  @Override
  public int hashCode() {
    return Objects.hash(messages, expectedLastSeq);
  }

  @Override
  public String toString() {
    StringBuilder sb = new StringBuilder();
    sb.append("class AppendMessages {\n");
    
    sb.append("    messages: ").append(toIndentedString(messages)).append("\n");
    sb.append("    expectedLastSeq: ").append(toIndentedString(expectedLastSeq)).append("\n");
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
