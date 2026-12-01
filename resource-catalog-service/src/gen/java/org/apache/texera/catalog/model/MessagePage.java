// Generated from the Texera API contract (api/) by openapi-generator. Do not edit.
package org.apache.texera.catalog.model;

import java.util.ArrayList;
import java.util.Arrays;
import java.util.List;
import org.apache.texera.catalog.model.Message;

import java.util.Objects;
import com.fasterxml.jackson.annotation.JsonProperty;
import com.fasterxml.jackson.annotation.JsonCreator;
import com.fasterxml.jackson.annotation.JsonValue;
import com.fasterxml.jackson.annotation.JsonTypeName;

/**
 * Messages of a conversation, in their order.
 **/

@JsonTypeName("MessagePage")

public class MessagePage   {
  private List<Message> items = new ArrayList<>();
  private Integer lastSeq;

  public MessagePage() {
  }

  @JsonCreator
  public MessagePage(
    @JsonProperty(required = true, value = "items") List<Message> items,
    @JsonProperty(required = true, value = "lastSeq") Integer lastSeq
  ) {
    this.items = items;
    this.lastSeq = lastSeq;
  }

  /**
   **/
  public MessagePage items(List<Message> items) {
    this.items = items;
    return this;
  }

  
  @JsonProperty(required = true, value = "items")
  public List<Message> getItems() {
    return items;
  }

  @JsonProperty(required = true, value = "items")
  public void setItems(List<Message> items) {
    this.items = items;
  }

  public MessagePage addItemsItem(Message itemsItem) {
    if (this.items == null) {
      this.items = new ArrayList<>();
    }

    this.items.add(itemsItem);
    return this;
  }

  public MessagePage removeItemsItem(Message itemsItem) {
    if (itemsItem != null && this.items != null) {
      this.items.remove(itemsItem);
    }

    return this;
  }
  /**
   * The seq of the conversation&#39;s last message, 0 while it holds none: a reader who has it has read them all.
   **/
  public MessagePage lastSeq(Integer lastSeq) {
    this.lastSeq = lastSeq;
    return this;
  }

  
  @JsonProperty(required = true, value = "lastSeq")
  public Integer getLastSeq() {
    return lastSeq;
  }

  @JsonProperty(required = true, value = "lastSeq")
  public void setLastSeq(Integer lastSeq) {
    this.lastSeq = lastSeq;
  }


  @Override
  public boolean equals(Object o) {
    if (this == o) {
      return true;
    }
    if (o == null || getClass() != o.getClass()) {
      return false;
    }
    MessagePage messagePage = (MessagePage) o;
    return Objects.equals(this.items, messagePage.items) &&
        Objects.equals(this.lastSeq, messagePage.lastSeq);
  }

  @Override
  public int hashCode() {
    return Objects.hash(items, lastSeq);
  }

  @Override
  public String toString() {
    StringBuilder sb = new StringBuilder();
    sb.append("class MessagePage {\n");
    
    sb.append("    items: ").append(toIndentedString(items)).append("\n");
    sb.append("    lastSeq: ").append(toIndentedString(lastSeq)).append("\n");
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
