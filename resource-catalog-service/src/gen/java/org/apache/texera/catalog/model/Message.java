// Generated from the Texera API contract (api/) by openapi-generator. Do not edit.
package org.apache.texera.catalog.model;

import java.time.OffsetDateTime;
import java.util.HashMap;
import java.util.Map;
import org.apache.texera.catalog.model.MessageRole;
import org.apache.texera.catalog.model.UserRef;

import java.util.Objects;
import com.fasterxml.jackson.annotation.JsonProperty;
import com.fasterxml.jackson.annotation.JsonCreator;
import com.fasterxml.jackson.annotation.JsonValue;
import com.fasterxml.jackson.annotation.JsonTypeName;

/**
 * One message of a conversation.
 **/

@JsonTypeName("Message")

public class Message   {
  private Integer seq;
  private MessageRole role;
  private Object content = null;
  private UserRef sender;
  private OffsetDateTime creationTime;
  private Map<String, Object> meta = new HashMap<>();

  public Message() {
  }

  @JsonCreator
  public Message(
    @JsonProperty(required = true, value = "seq") Integer seq,
    @JsonProperty(required = true, value = "role") MessageRole role,
    @JsonProperty(required = true, value = "content") Object content,
    @JsonProperty(required = true, value = "creationTime") OffsetDateTime creationTime
  ) {
    this.seq = seq;
    this.role = role;
    this.content = content;
    this.creationTime = creationTime;
  }

  /**
   * The message&#39;s place in its conversation, starting at 1.
   **/
  public Message seq(Integer seq) {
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
   **/
  public Message role(MessageRole role) {
    this.role = role;
    return this;
  }

  
  @JsonProperty(required = true, value = "role")
  public MessageRole getRole() {
    return role;
  }

  @JsonProperty(required = true, value = "role")
  public void setRole(MessageRole role) {
    this.role = role;
  }

  /**
   * The content, in the AI SDK&#39;s own shape for a message of its role (text, or a list of parts), stored as it is.
   **/
  public Message content(Object content) {
    this.content = content;
    return this;
  }

  
  @JsonProperty(required = true, value = "content")
  public Object getContent() {
    return content;
  }

  @JsonProperty(required = true, value = "content")
  public void setContent(Object content) {
    this.content = content;
  }

  /**
   * The user who sent the message, for one a person sent.
   **/
  public Message sender(UserRef sender) {
    this.sender = sender;
    return this;
  }

  
  @JsonProperty("sender")
  public UserRef getSender() {
    return sender;
  }

  @JsonProperty("sender")
  public void setSender(UserRef sender) {
    this.sender = sender;
  }

  /**
   * When the message was appended.
   **/
  public Message creationTime(OffsetDateTime creationTime) {
    this.creationTime = creationTime;
    return this;
  }

  
  @JsonProperty(required = true, value = "creationTime")
  public OffsetDateTime getCreationTime() {
    return creationTime;
  }

  @JsonProperty(required = true, value = "creationTime")
  public void setCreationTime(OffsetDateTime creationTime) {
    this.creationTime = creationTime;
  }

  /**
   * What is kept beside the content, such as what the model&#39;s answer used.
   **/
  public Message meta(Map<String, Object> meta) {
    this.meta = meta;
    return this;
  }

  
  @JsonProperty("meta")
  public Map<String, Object> getMeta() {
    return meta;
  }

  @JsonProperty("meta")
  public void setMeta(Map<String, Object> meta) {
    this.meta = meta;
  }

  public Message putMetaItem(String key, Object metaItem) {
    if (this.meta == null) {
      this.meta = new HashMap<>();
    }

    this.meta.put(key, metaItem);
    return this;
  }

  public Message removeMetaItem(String key) {
    if (this.meta != null) {
      this.meta.remove(key);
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
    Message message = (Message) o;
    return Objects.equals(this.seq, message.seq) &&
        Objects.equals(this.role, message.role) &&
        Objects.equals(this.content, message.content) &&
        Objects.equals(this.sender, message.sender) &&
        Objects.equals(this.creationTime, message.creationTime) &&
        Objects.equals(this.meta, message.meta);
  }

  @Override
  public int hashCode() {
    return Objects.hash(seq, role, content, sender, creationTime, meta);
  }

  @Override
  public String toString() {
    StringBuilder sb = new StringBuilder();
    sb.append("class Message {\n");
    
    sb.append("    seq: ").append(toIndentedString(seq)).append("\n");
    sb.append("    role: ").append(toIndentedString(role)).append("\n");
    sb.append("    content: ").append(toIndentedString(content)).append("\n");
    sb.append("    sender: ").append(toIndentedString(sender)).append("\n");
    sb.append("    creationTime: ").append(toIndentedString(creationTime)).append("\n");
    sb.append("    meta: ").append(toIndentedString(meta)).append("\n");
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
