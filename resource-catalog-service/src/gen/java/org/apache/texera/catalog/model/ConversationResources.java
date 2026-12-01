// Generated from the Texera API contract (api/) by openapi-generator. Do not edit.
package org.apache.texera.catalog.model;

import java.util.ArrayList;
import java.util.Arrays;
import java.util.List;
import org.apache.texera.catalog.model.ReadResource;
import org.apache.texera.catalog.model.Resource;

import java.util.Objects;
import com.fasterxml.jackson.annotation.JsonProperty;
import com.fasterxml.jackson.annotation.JsonCreator;
import com.fasterxml.jackson.annotation.JsonValue;
import com.fasterxml.jackson.annotation.JsonTypeName;

/**
 * What a conversation made and what it read.
 **/

@JsonTypeName("ConversationResources")

public class ConversationResources   {
  private List<Resource> created = new ArrayList<>();
  private List<ReadResource> read = new ArrayList<>();

  public ConversationResources() {
  }

  @JsonCreator
  public ConversationResources(
    @JsonProperty(required = true, value = "created") List<Resource> created,
    @JsonProperty(required = true, value = "read") List<ReadResource> read
  ) {
    this.created = created;
    this.read = read;
  }

  /**
   * The resources made in the conversation.
   **/
  public ConversationResources created(List<Resource> created) {
    this.created = created;
    return this;
  }

  
  @JsonProperty(required = true, value = "created")
  public List<Resource> getCreated() {
    return created;
  }

  @JsonProperty(required = true, value = "created")
  public void setCreated(List<Resource> created) {
    this.created = created;
  }

  public ConversationResources addCreatedItem(Resource createdItem) {
    if (this.created == null) {
      this.created = new ArrayList<>();
    }

    this.created.add(createdItem);
    return this;
  }

  public ConversationResources removeCreatedItem(Resource createdItem) {
    if (createdItem != null && this.created != null) {
      this.created.remove(createdItem);
    }

    return this;
  }
  /**
   * The resources the conversation read.
   **/
  public ConversationResources read(List<ReadResource> read) {
    this.read = read;
    return this;
  }

  
  @JsonProperty(required = true, value = "read")
  public List<ReadResource> getRead() {
    return read;
  }

  @JsonProperty(required = true, value = "read")
  public void setRead(List<ReadResource> read) {
    this.read = read;
  }

  public ConversationResources addReadItem(ReadResource readItem) {
    if (this.read == null) {
      this.read = new ArrayList<>();
    }

    this.read.add(readItem);
    return this;
  }

  public ConversationResources removeReadItem(ReadResource readItem) {
    if (readItem != null && this.read != null) {
      this.read.remove(readItem);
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
    ConversationResources conversationResources = (ConversationResources) o;
    return Objects.equals(this.created, conversationResources.created) &&
        Objects.equals(this.read, conversationResources.read);
  }

  @Override
  public int hashCode() {
    return Objects.hash(created, read);
  }

  @Override
  public String toString() {
    StringBuilder sb = new StringBuilder();
    sb.append("class ConversationResources {\n");
    
    sb.append("    created: ").append(toIndentedString(created)).append("\n");
    sb.append("    read: ").append(toIndentedString(read)).append("\n");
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
