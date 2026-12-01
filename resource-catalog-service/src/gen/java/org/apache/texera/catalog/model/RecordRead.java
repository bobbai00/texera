// Generated from the Texera API contract (api/) by openapi-generator. Do not edit.
package org.apache.texera.catalog.model;


import java.util.Objects;
import com.fasterxml.jackson.annotation.JsonProperty;
import com.fasterxml.jackson.annotation.JsonCreator;
import com.fasterxml.jackson.annotation.JsonValue;
import com.fasterxml.jackson.annotation.JsonTypeName;

/**
 * A resource that a conversation read, to record.
 **/

@JsonTypeName("RecordRead")

public class RecordRead   {
  private Integer rid;
  private Integer vno;

  public RecordRead() {
  }

  @JsonCreator
  public RecordRead(
    @JsonProperty(required = true, value = "rid") Integer rid
  ) {
    this.rid = rid;
  }

  /**
   * The id of a resource. One sequence numbers the resources of every kind, so a rid names one resource whatever its kind.
   **/
  public RecordRead rid(Integer rid) {
    this.rid = rid;
    return this;
  }

  
  @JsonProperty(required = true, value = "rid")
  public Integer getRid() {
    return rid;
  }

  @JsonProperty(required = true, value = "rid")
  public void setRid(Integer rid) {
    this.rid = rid;
  }

  /**
   * The version it read, where it read one.
   **/
  public RecordRead vno(Integer vno) {
    this.vno = vno;
    return this;
  }

  
  @JsonProperty("vno")
  public Integer getVno() {
    return vno;
  }

  @JsonProperty("vno")
  public void setVno(Integer vno) {
    this.vno = vno;
  }


  @Override
  public boolean equals(Object o) {
    if (this == o) {
      return true;
    }
    if (o == null || getClass() != o.getClass()) {
      return false;
    }
    RecordRead recordRead = (RecordRead) o;
    return Objects.equals(this.rid, recordRead.rid) &&
        Objects.equals(this.vno, recordRead.vno);
  }

  @Override
  public int hashCode() {
    return Objects.hash(rid, vno);
  }

  @Override
  public String toString() {
    StringBuilder sb = new StringBuilder();
    sb.append("class RecordRead {\n");
    
    sb.append("    rid: ").append(toIndentedString(rid)).append("\n");
    sb.append("    vno: ").append(toIndentedString(vno)).append("\n");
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
