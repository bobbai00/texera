// Generated from the Texera API contract (api/) by openapi-generator. Do not edit.
package org.apache.texera.catalog.model;

import java.util.ArrayList;
import java.util.Arrays;
import java.util.List;
import org.apache.texera.catalog.model.LineageEnd;
import org.apache.texera.catalog.model.LineagePart;
import org.apache.texera.catalog.model.LineageRelation;

import java.util.Objects;
import com.fasterxml.jackson.annotation.JsonProperty;
import com.fasterxml.jackson.annotation.JsonCreator;
import com.fasterxml.jackson.annotation.JsonValue;
import com.fasterxml.jackson.annotation.JsonTypeName;

/**
 * An arrow from a source into a workflow version that reads it or was made from it, with the operators it joins.
 **/

@JsonTypeName("LineageEdge")

public class LineageEdge   {
  private LineageEnd from;
  private LineageEnd to;
  private LineageRelation relation;
  private Boolean executed;
  private List<LineagePart> parts = new ArrayList<>();

  public LineageEdge() {
  }

  @JsonCreator
  public LineageEdge(
    @JsonProperty(required = true, value = "from") LineageEnd from,
    @JsonProperty(required = true, value = "to") LineageEnd to,
    @JsonProperty(required = true, value = "relation") LineageRelation relation,
    @JsonProperty(required = true, value = "executed") Boolean executed,
    @JsonProperty(required = true, value = "parts") List<LineagePart> parts
  ) {
    this.from = from;
    this.to = to;
    this.relation = relation;
    this.executed = executed;
    this.parts = parts;
  }

  /**
   **/
  public LineageEdge from(LineageEnd from) {
    this.from = from;
    return this;
  }

  
  @JsonProperty(required = true, value = "from")
  public LineageEnd getFrom() {
    return from;
  }

  @JsonProperty(required = true, value = "from")
  public void setFrom(LineageEnd from) {
    this.from = from;
  }

  /**
   **/
  public LineageEdge to(LineageEnd to) {
    this.to = to;
    return this;
  }

  
  @JsonProperty(required = true, value = "to")
  public LineageEnd getTo() {
    return to;
  }

  @JsonProperty(required = true, value = "to")
  public void setTo(LineageEnd to) {
    this.to = to;
  }

  /**
   **/
  public LineageEdge relation(LineageRelation relation) {
    this.relation = relation;
    return this;
  }

  
  @JsonProperty(required = true, value = "relation")
  public LineageRelation getRelation() {
    return relation;
  }

  @JsonProperty(required = true, value = "relation")
  public void setRelation(LineageRelation relation) {
    this.relation = relation;
  }

  /**
   * An execution of the workflow version executed one of the operators, or reused its result; false while the version only names the source.
   **/
  public LineageEdge executed(Boolean executed) {
    this.executed = executed;
    return this;
  }

  
  @JsonProperty(required = true, value = "executed")
  public Boolean getExecuted() {
    return executed;
  }

  @JsonProperty(required = true, value = "executed")
  public void setExecuted(Boolean executed) {
    this.executed = executed;
  }

  /**
   * The operators it joins, each with what it names of the source, in the order the version has them: an operator made from two functions of a file is here twice, once with each.
   **/
  public LineageEdge parts(List<LineagePart> parts) {
    this.parts = parts;
    return this;
  }

  
  @JsonProperty(required = true, value = "parts")
  public List<LineagePart> getParts() {
    return parts;
  }

  @JsonProperty(required = true, value = "parts")
  public void setParts(List<LineagePart> parts) {
    this.parts = parts;
  }

  public LineageEdge addPartsItem(LineagePart partsItem) {
    if (this.parts == null) {
      this.parts = new ArrayList<>();
    }

    this.parts.add(partsItem);
    return this;
  }

  public LineageEdge removePartsItem(LineagePart partsItem) {
    if (partsItem != null && this.parts != null) {
      this.parts.remove(partsItem);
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
    LineageEdge lineageEdge = (LineageEdge) o;
    return Objects.equals(this.from, lineageEdge.from) &&
        Objects.equals(this.to, lineageEdge.to) &&
        Objects.equals(this.relation, lineageEdge.relation) &&
        Objects.equals(this.executed, lineageEdge.executed) &&
        Objects.equals(this.parts, lineageEdge.parts);
  }

  @Override
  public int hashCode() {
    return Objects.hash(from, to, relation, executed, parts);
  }

  @Override
  public String toString() {
    StringBuilder sb = new StringBuilder();
    sb.append("class LineageEdge {\n");
    
    sb.append("    from: ").append(toIndentedString(from)).append("\n");
    sb.append("    to: ").append(toIndentedString(to)).append("\n");
    sb.append("    relation: ").append(toIndentedString(relation)).append("\n");
    sb.append("    executed: ").append(toIndentedString(executed)).append("\n");
    sb.append("    parts: ").append(toIndentedString(parts)).append("\n");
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
