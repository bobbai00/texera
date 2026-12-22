// Generated from the Texera API contract (api/) by openapi-generator. Do not edit.
package org.apache.texera.catalog.model;

import java.time.OffsetDateTime;
import org.apache.texera.catalog.model.LineageOutcome;
import org.apache.texera.catalog.model.LineageUnit;

import java.util.Objects;
import com.fasterxml.jackson.annotation.JsonProperty;
import com.fasterxml.jackson.annotation.JsonCreator;
import com.fasterxml.jackson.annotation.JsonValue;
import com.fasterxml.jackson.annotation.JsonTypeName;

/**
 * An execution of a workflow version on the graph.
 **/

@JsonTypeName("LineageExecution")

public class LineageExecution   {
  private Integer eid;
  private Integer workflow;
  private Integer vno;
  private String name;
  private LineageOutcome outcome;
  private OffsetDateTime startedAt;
  private OffsetDateTime endedAt;
  private String startedBy;
  private Boolean askedByAgent;
  private String approvedBy;
  private Integer kept;
  private Integer reused;
  private LineageUnit unit;

  public LineageExecution() {
  }

  @JsonCreator
  public LineageExecution(
    @JsonProperty(required = true, value = "eid") Integer eid,
    @JsonProperty(required = true, value = "workflow") Integer workflow,
    @JsonProperty(required = true, value = "vno") Integer vno,
    @JsonProperty(required = true, value = "name") String name,
    @JsonProperty(required = true, value = "outcome") LineageOutcome outcome,
    @JsonProperty(required = true, value = "startedAt") OffsetDateTime startedAt,
    @JsonProperty(required = true, value = "askedByAgent") Boolean askedByAgent,
    @JsonProperty(required = true, value = "kept") Integer kept,
    @JsonProperty(required = true, value = "reused") Integer reused
  ) {
    this.eid = eid;
    this.workflow = workflow;
    this.vno = vno;
    this.name = name;
    this.outcome = outcome;
    this.startedAt = startedAt;
    this.askedByAgent = askedByAgent;
    this.kept = kept;
    this.reused = reused;
  }

  /**
   **/
  public LineageExecution eid(Integer eid) {
    this.eid = eid;
    return this;
  }

  
  @JsonProperty(required = true, value = "eid")
  public Integer getEid() {
    return eid;
  }

  @JsonProperty(required = true, value = "eid")
  public void setEid(Integer eid) {
    this.eid = eid;
  }

  /**
   * The workflow it executed.
   **/
  public LineageExecution workflow(Integer workflow) {
    this.workflow = workflow;
    return this;
  }

  
  @JsonProperty(required = true, value = "workflow")
  public Integer getWorkflow() {
    return workflow;
  }

  @JsonProperty(required = true, value = "workflow")
  public void setWorkflow(Integer workflow) {
    this.workflow = workflow;
  }

  /**
   * The version of the workflow it executed.
   **/
  public LineageExecution vno(Integer vno) {
    this.vno = vno;
    return this;
  }

  
  @JsonProperty(required = true, value = "vno")
  public Integer getVno() {
    return vno;
  }

  @JsonProperty(required = true, value = "vno")
  public void setVno(Integer vno) {
    this.vno = vno;
  }

  /**
   **/
  public LineageExecution name(String name) {
    this.name = name;
    return this;
  }

  
  @JsonProperty(required = true, value = "name")
  public String getName() {
    return name;
  }

  @JsonProperty(required = true, value = "name")
  public void setName(String name) {
    this.name = name;
  }

  /**
   **/
  public LineageExecution outcome(LineageOutcome outcome) {
    this.outcome = outcome;
    return this;
  }

  
  @JsonProperty(required = true, value = "outcome")
  public LineageOutcome getOutcome() {
    return outcome;
  }

  @JsonProperty(required = true, value = "outcome")
  public void setOutcome(LineageOutcome outcome) {
    this.outcome = outcome;
  }

  /**
   **/
  public LineageExecution startedAt(OffsetDateTime startedAt) {
    this.startedAt = startedAt;
    return this;
  }

  
  @JsonProperty(required = true, value = "startedAt")
  public OffsetDateTime getStartedAt() {
    return startedAt;
  }

  @JsonProperty(required = true, value = "startedAt")
  public void setStartedAt(OffsetDateTime startedAt) {
    this.startedAt = startedAt;
  }

  /**
   * When it ended; absent while it is running.
   **/
  public LineageExecution endedAt(OffsetDateTime endedAt) {
    this.endedAt = endedAt;
    return this;
  }

  
  @JsonProperty("endedAt")
  public OffsetDateTime getEndedAt() {
    return endedAt;
  }

  @JsonProperty("endedAt")
  public void setEndedAt(OffsetDateTime endedAt) {
    this.endedAt = endedAt;
  }

  /**
   * Who started it, by name: whoever asked for it, or the person the agent asked for it for, in their chat.
   **/
  public LineageExecution startedBy(String startedBy) {
    this.startedBy = startedBy;
    return this;
  }

  
  @JsonProperty("startedBy")
  public String getStartedBy() {
    return startedBy;
  }

  @JsonProperty("startedBy")
  public void setStartedBy(String startedBy) {
    this.startedBy = startedBy;
  }

  /**
   * Whether the agent asked for it, in a chat, for whoever started it.
   **/
  public LineageExecution askedByAgent(Boolean askedByAgent) {
    this.askedByAgent = askedByAgent;
    return this;
  }

  
  @JsonProperty(required = true, value = "askedByAgent")
  public Boolean getAskedByAgent() {
    return askedByAgent;
  }

  @JsonProperty(required = true, value = "askedByAgent")
  public void setAskedByAgent(Boolean askedByAgent) {
    this.askedByAgent = askedByAgent;
  }

  /**
   * Who approved it, by name: whoever picked Approve when the agent asked to execute. None for a person&#39;s own execution, which needs no approval, nor for one the agent asked for without asking first.
   **/
  public LineageExecution approvedBy(String approvedBy) {
    this.approvedBy = approvedBy;
    return this;
  }

  
  @JsonProperty("approvedBy")
  public String getApprovedBy() {
    return approvedBy;
  }

  @JsonProperty("approvedBy")
  public void setApprovedBy(String approvedBy) {
    this.approvedBy = approvedBy;
  }

  /**
   * How many of the results on the graph it kept.
   **/
  public LineageExecution kept(Integer kept) {
    this.kept = kept;
    return this;
  }

  
  @JsonProperty(required = true, value = "kept")
  public Integer getKept() {
    return kept;
  }

  @JsonProperty(required = true, value = "kept")
  public void setKept(Integer kept) {
    this.kept = kept;
  }

  /**
   * How many of those it reused from an earlier execution instead of computing them.
   **/
  public LineageExecution reused(Integer reused) {
    this.reused = reused;
    return this;
  }

  
  @JsonProperty(required = true, value = "reused")
  public Integer getReused() {
    return reused;
  }

  @JsonProperty(required = true, value = "reused")
  public void setReused(Integer reused) {
    this.reused = reused;
  }

  /**
   * The computing unit it executed on, when the caller may see it.
   **/
  public LineageExecution unit(LineageUnit unit) {
    this.unit = unit;
    return this;
  }

  
  @JsonProperty("unit")
  public LineageUnit getUnit() {
    return unit;
  }

  @JsonProperty("unit")
  public void setUnit(LineageUnit unit) {
    this.unit = unit;
  }


  @Override
  public boolean equals(Object o) {
    if (this == o) {
      return true;
    }
    if (o == null || getClass() != o.getClass()) {
      return false;
    }
    LineageExecution lineageExecution = (LineageExecution) o;
    return Objects.equals(this.eid, lineageExecution.eid) &&
        Objects.equals(this.workflow, lineageExecution.workflow) &&
        Objects.equals(this.vno, lineageExecution.vno) &&
        Objects.equals(this.name, lineageExecution.name) &&
        Objects.equals(this.outcome, lineageExecution.outcome) &&
        Objects.equals(this.startedAt, lineageExecution.startedAt) &&
        Objects.equals(this.endedAt, lineageExecution.endedAt) &&
        Objects.equals(this.startedBy, lineageExecution.startedBy) &&
        Objects.equals(this.askedByAgent, lineageExecution.askedByAgent) &&
        Objects.equals(this.approvedBy, lineageExecution.approvedBy) &&
        Objects.equals(this.kept, lineageExecution.kept) &&
        Objects.equals(this.reused, lineageExecution.reused) &&
        Objects.equals(this.unit, lineageExecution.unit);
  }

  @Override
  public int hashCode() {
    return Objects.hash(eid, workflow, vno, name, outcome, startedAt, endedAt, startedBy, askedByAgent, approvedBy, kept, reused, unit);
  }

  @Override
  public String toString() {
    StringBuilder sb = new StringBuilder();
    sb.append("class LineageExecution {\n");
    
    sb.append("    eid: ").append(toIndentedString(eid)).append("\n");
    sb.append("    workflow: ").append(toIndentedString(workflow)).append("\n");
    sb.append("    vno: ").append(toIndentedString(vno)).append("\n");
    sb.append("    name: ").append(toIndentedString(name)).append("\n");
    sb.append("    outcome: ").append(toIndentedString(outcome)).append("\n");
    sb.append("    startedAt: ").append(toIndentedString(startedAt)).append("\n");
    sb.append("    endedAt: ").append(toIndentedString(endedAt)).append("\n");
    sb.append("    startedBy: ").append(toIndentedString(startedBy)).append("\n");
    sb.append("    askedByAgent: ").append(toIndentedString(askedByAgent)).append("\n");
    sb.append("    approvedBy: ").append(toIndentedString(approvedBy)).append("\n");
    sb.append("    kept: ").append(toIndentedString(kept)).append("\n");
    sb.append("    reused: ").append(toIndentedString(reused)).append("\n");
    sb.append("    unit: ").append(toIndentedString(unit)).append("\n");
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
