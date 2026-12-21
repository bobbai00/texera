// Generated from the Texera API contract (api/) by openapi-generator. Do not edit.
package org.apache.texera.common.compiler.workflow;


import java.util.Objects;
import com.fasterxml.jackson.annotation.JsonProperty;
import com.fasterxml.jackson.annotation.JsonCreator;
import com.fasterxml.jackson.annotation.JsonValue;
import com.fasterxml.jackson.annotation.JsonTypeName;

/**
 * A place on a workflow&#39;s canvas.
 **/

@JsonTypeName("Point")

public class Point   {
  private Double x;
  private Double y;

  public Point() {
  }

  @JsonCreator
  public Point(
    @JsonProperty(required = true, value = "x") Double x,
    @JsonProperty(required = true, value = "y") Double y
  ) {
    this.x = x;
    this.y = y;
  }

  /**
   **/
  public Point x(Double x) {
    this.x = x;
    return this;
  }

  
  @JsonProperty(required = true, value = "x")
  public Double getX() {
    return x;
  }

  @JsonProperty(required = true, value = "x")
  public void setX(Double x) {
    this.x = x;
  }

  /**
   **/
  public Point y(Double y) {
    this.y = y;
    return this;
  }

  
  @JsonProperty(required = true, value = "y")
  public Double getY() {
    return y;
  }

  @JsonProperty(required = true, value = "y")
  public void setY(Double y) {
    this.y = y;
  }


  @Override
  public boolean equals(Object o) {
    if (this == o) {
      return true;
    }
    if (o == null || getClass() != o.getClass()) {
      return false;
    }
    Point point = (Point) o;
    return Objects.equals(this.x, point.x) &&
        Objects.equals(this.y, point.y);
  }

  @Override
  public int hashCode() {
    return Objects.hash(x, y);
  }

  @Override
  public String toString() {
    StringBuilder sb = new StringBuilder();
    sb.append("class Point {\n");
    
    sb.append("    x: ").append(toIndentedString(x)).append("\n");
    sb.append("    y: ").append(toIndentedString(y)).append("\n");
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
