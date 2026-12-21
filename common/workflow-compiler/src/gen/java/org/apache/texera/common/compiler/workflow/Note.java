// Generated from the Texera API contract (api/) by openapi-generator. Do not edit.
package org.apache.texera.common.compiler.workflow;

import java.util.ArrayList;
import java.util.Arrays;
import java.util.List;
import org.apache.texera.common.compiler.workflow.NoteComment;
import org.apache.texera.common.compiler.workflow.Point;

import java.util.Objects;
import com.fasterxml.jackson.annotation.JsonProperty;
import com.fasterxml.jackson.annotation.JsonCreator;
import com.fasterxml.jackson.annotation.JsonValue;
import com.fasterxml.jackson.annotation.JsonTypeName;

/**
 * A note on a workflow: a thread of comments, at its place.
 **/

@JsonTypeName("Note")

public class Note   {
  private String id;
  private List<NoteComment> comments = new ArrayList<>();
  private Point position;

  public Note() {
  }

  @JsonCreator
  public Note(
    @JsonProperty(required = true, value = "id") String id,
    @JsonProperty(required = true, value = "comments") List<NoteComment> comments,
    @JsonProperty(required = true, value = "position") Point position
  ) {
    this.id = id;
    this.comments = comments;
    this.position = position;
  }

  /**
   * Its id on the workflow.
   **/
  public Note id(String id) {
    this.id = id;
    return this;
  }

  
  @JsonProperty(required = true, value = "id")
  public String getId() {
    return id;
  }

  @JsonProperty(required = true, value = "id")
  public void setId(String id) {
    this.id = id;
  }

  /**
   **/
  public Note comments(List<NoteComment> comments) {
    this.comments = comments;
    return this;
  }

  
  @JsonProperty(required = true, value = "comments")
  public List<NoteComment> getComments() {
    return comments;
  }

  @JsonProperty(required = true, value = "comments")
  public void setComments(List<NoteComment> comments) {
    this.comments = comments;
  }

  public Note addCommentsItem(NoteComment commentsItem) {
    if (this.comments == null) {
      this.comments = new ArrayList<>();
    }

    this.comments.add(commentsItem);
    return this;
  }

  public Note removeCommentsItem(NoteComment commentsItem) {
    if (commentsItem != null && this.comments != null) {
      this.comments.remove(commentsItem);
    }

    return this;
  }
  /**
   **/
  public Note position(Point position) {
    this.position = position;
    return this;
  }

  
  @JsonProperty(required = true, value = "position")
  public Point getPosition() {
    return position;
  }

  @JsonProperty(required = true, value = "position")
  public void setPosition(Point position) {
    this.position = position;
  }


  @Override
  public boolean equals(Object o) {
    if (this == o) {
      return true;
    }
    if (o == null || getClass() != o.getClass()) {
      return false;
    }
    Note note = (Note) o;
    return Objects.equals(this.id, note.id) &&
        Objects.equals(this.comments, note.comments) &&
        Objects.equals(this.position, note.position);
  }

  @Override
  public int hashCode() {
    return Objects.hash(id, comments, position);
  }

  @Override
  public String toString() {
    StringBuilder sb = new StringBuilder();
    sb.append("class Note {\n");
    
    sb.append("    id: ").append(toIndentedString(id)).append("\n");
    sb.append("    comments: ").append(toIndentedString(comments)).append("\n");
    sb.append("    position: ").append(toIndentedString(position)).append("\n");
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
