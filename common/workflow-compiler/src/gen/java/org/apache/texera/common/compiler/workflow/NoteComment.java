// Generated from the Texera API contract (api/) by openapi-generator. Do not edit.
package org.apache.texera.common.compiler.workflow;

import java.time.OffsetDateTime;

import java.util.Objects;
import com.fasterxml.jackson.annotation.JsonProperty;
import com.fasterxml.jackson.annotation.JsonCreator;
import com.fasterxml.jackson.annotation.JsonValue;
import com.fasterxml.jackson.annotation.JsonTypeName;

/**
 * A comment in a note.
 **/

@JsonTypeName("NoteComment")

public class NoteComment   {
  private String content;
  private OffsetDateTime creationTime;
  private String creatorName;
  private Integer creatorID;

  public NoteComment() {
  }

  @JsonCreator
  public NoteComment(
    @JsonProperty(required = true, value = "content") String content,
    @JsonProperty(required = true, value = "creationTime") OffsetDateTime creationTime,
    @JsonProperty(required = true, value = "creatorName") String creatorName,
    @JsonProperty(required = true, value = "creatorID") Integer creatorID
  ) {
    this.content = content;
    this.creationTime = creationTime;
    this.creatorName = creatorName;
    this.creatorID = creatorID;
  }

  /**
   **/
  public NoteComment content(String content) {
    this.content = content;
    return this;
  }

  
  @JsonProperty(required = true, value = "content")
  public String getContent() {
    return content;
  }

  @JsonProperty(required = true, value = "content")
  public void setContent(String content) {
    this.content = content;
  }

  /**
   **/
  public NoteComment creationTime(OffsetDateTime creationTime) {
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
   **/
  public NoteComment creatorName(String creatorName) {
    this.creatorName = creatorName;
    return this;
  }

  
  @JsonProperty(required = true, value = "creatorName")
  public String getCreatorName() {
    return creatorName;
  }

  @JsonProperty(required = true, value = "creatorName")
  public void setCreatorName(String creatorName) {
    this.creatorName = creatorName;
  }

  /**
   * The id of a user.
   **/
  public NoteComment creatorID(Integer creatorID) {
    this.creatorID = creatorID;
    return this;
  }

  
  @JsonProperty(required = true, value = "creatorID")
  public Integer getCreatorID() {
    return creatorID;
  }

  @JsonProperty(required = true, value = "creatorID")
  public void setCreatorID(Integer creatorID) {
    this.creatorID = creatorID;
  }


  @Override
  public boolean equals(Object o) {
    if (this == o) {
      return true;
    }
    if (o == null || getClass() != o.getClass()) {
      return false;
    }
    NoteComment noteComment = (NoteComment) o;
    return Objects.equals(this.content, noteComment.content) &&
        Objects.equals(this.creationTime, noteComment.creationTime) &&
        Objects.equals(this.creatorName, noteComment.creatorName) &&
        Objects.equals(this.creatorID, noteComment.creatorID);
  }

  @Override
  public int hashCode() {
    return Objects.hash(content, creationTime, creatorName, creatorID);
  }

  @Override
  public String toString() {
    StringBuilder sb = new StringBuilder();
    sb.append("class NoteComment {\n");
    
    sb.append("    content: ").append(toIndentedString(content)).append("\n");
    sb.append("    creationTime: ").append(toIndentedString(creationTime)).append("\n");
    sb.append("    creatorName: ").append(toIndentedString(creatorName)).append("\n");
    sb.append("    creatorID: ").append(toIndentedString(creatorID)).append("\n");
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
