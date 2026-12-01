// Generated from the Texera API contract (api/) by openapi-generator. Do not edit.
package org.apache.texera.catalog.model;

import java.util.HashMap;
import java.util.Map;
import org.apache.texera.catalog.model.MessageRole;

import java.util.Objects;
import com.fasterxml.jackson.annotation.JsonProperty;
import com.fasterxml.jackson.annotation.JsonCreator;
import com.fasterxml.jackson.annotation.JsonValue;
import com.fasterxml.jackson.annotation.JsonTypeName;

/**
 * A message to append.
 **/

@JsonTypeName("NewMessage")

public class NewMessage   {
  private MessageRole role;
  private Object content = null;
  private Map<String, Object> meta = new HashMap<>();

  public NewMessage() {
  }

  @JsonCreator
  public NewMessage(
    @JsonProperty(required = true, value = "role") MessageRole role,
    @JsonProperty(required = true, value = "content") Object content
  ) {
    this.role = role;
    this.content = content;
  }

  /**
   **/
  public NewMessage role(MessageRole role) {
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
   * The content, in the AI SDK&#39;s own shape for a message of its role, stored as it is.
   **/
  public NewMessage content(Object content) {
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
   * What to keep beside the content.
   **/
  public NewMessage meta(Map<String, Object> meta) {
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

  public NewMessage putMetaItem(String key, Object metaItem) {
    if (this.meta == null) {
      this.meta = new HashMap<>();
    }

    this.meta.put(key, metaItem);
    return this;
  }

  public NewMessage removeMetaItem(String key) {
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
    NewMessage newMessage = (NewMessage) o;
    return Objects.equals(this.role, newMessage.role) &&
        Objects.equals(this.content, newMessage.content) &&
        Objects.equals(this.meta, newMessage.meta);
  }

  @Override
  public int hashCode() {
    return Objects.hash(role, content, meta);
  }

  @Override
  public String toString() {
    StringBuilder sb = new StringBuilder();
    sb.append("class NewMessage {\n");
    
    sb.append("    role: ").append(toIndentedString(role)).append("\n");
    sb.append("    content: ").append(toIndentedString(content)).append("\n");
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
