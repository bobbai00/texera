// Generated from the Texera API contract (api/) by openapi-generator. Do not edit.
package org.apache.texera.catalog.model;

import java.time.OffsetDateTime;
import java.util.ArrayList;
import java.util.Arrays;
import java.util.HashMap;
import java.util.List;
import java.util.Map;
import org.apache.texera.catalog.model.ExecutionEnvironment;
import org.apache.texera.catalog.model.ExecutionMessage;
import org.apache.texera.catalog.model.ExecutionState;
import org.apache.texera.catalog.model.OperatorOutput;
import org.apache.texera.catalog.model.OperatorRead;
import org.apache.texera.catalog.model.ResourceRef;
import org.apache.texera.catalog.model.UserRef;

import java.util.Objects;
import com.fasterxml.jackson.annotation.JsonProperty;
import com.fasterxml.jackson.annotation.JsonCreator;
import com.fasterxml.jackson.annotation.JsonValue;
import com.fasterxml.jackson.annotation.JsonTypeName;

/**
 * What an execution recorded of one operation of a workflow: the operation as it ran, whether the execution computed it or reused a result kept before, how it ended, what it read and made, where it ran, and who asked for the execution and who approved it.
 **/

@JsonTypeName("OperatorExecution")

public class OperatorExecution   {
  private Integer workflow;
  private Integer eid;
  private String operatorId;
  private Integer vno;
  private String operatorType;
  private String operatorVersion;
  private String name;
  private Map<String, Object> settings;
  private Boolean reused;
  private ExecutionState outcome;
  private String error;
  private OffsetDateTime startedAt;
  private OffsetDateTime endedAt;
  private UserRef askedBy;
  private String agent;
  private ExecutionMessage askedIn;
  private UserRef approvedBy;
  private ResourceRef computingUnit;
  private ExecutionEnvironment environment;
  private List<OperatorRead> reads;
  private List<OperatorOutput> outputs;

  public OperatorExecution() {
  }

  @JsonCreator
  public OperatorExecution(
    @JsonProperty(required = true, value = "workflow") Integer workflow,
    @JsonProperty(required = true, value = "eid") Integer eid,
    @JsonProperty(required = true, value = "operatorId") String operatorId,
    @JsonProperty(required = true, value = "vno") Integer vno,
    @JsonProperty(required = true, value = "operatorType") String operatorType,
    @JsonProperty(required = true, value = "operatorVersion") String operatorVersion,
    @JsonProperty(required = true, value = "settings") Map<String, Object> settings,
    @JsonProperty(required = true, value = "reused") Boolean reused,
    @JsonProperty(required = true, value = "startedAt") OffsetDateTime startedAt,
    @JsonProperty(required = true, value = "reads") List<OperatorRead> reads,
    @JsonProperty(required = true, value = "outputs") List<OperatorOutput> outputs
  ) {
    this.workflow = workflow;
    this.eid = eid;
    this.operatorId = operatorId;
    this.vno = vno;
    this.operatorType = operatorType;
    this.operatorVersion = operatorVersion;
    this.settings = settings;
    this.reused = reused;
    this.startedAt = startedAt;
    this.reads = reads;
    this.outputs = outputs;
  }

  /**
   * The workflow.
   **/
  public OperatorExecution workflow(Integer workflow) {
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
   **/
  public OperatorExecution eid(Integer eid) {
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
   * The operation&#39;s id in the workflow.
   **/
  public OperatorExecution operatorId(String operatorId) {
    this.operatorId = operatorId;
    return this;
  }

  
  @JsonProperty(required = true, value = "operatorId")
  public String getOperatorId() {
    return operatorId;
  }

  @JsonProperty(required = true, value = "operatorId")
  public void setOperatorId(String operatorId) {
    this.operatorId = operatorId;
  }

  /**
   * The version of the workflow the execution ran, which has the operation as it ran.
   **/
  public OperatorExecution vno(Integer vno) {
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
   * The operation&#39;s operator type, as it ran.
   **/
  public OperatorExecution operatorType(String operatorType) {
    this.operatorType = operatorType;
    return this;
  }

  
  @JsonProperty(required = true, value = "operatorType")
  public String getOperatorType() {
    return operatorType;
  }

  @JsonProperty(required = true, value = "operatorType")
  public void setOperatorType(String operatorType) {
    this.operatorType = operatorType;
  }

  /**
   **/
  public OperatorExecution operatorVersion(String operatorVersion) {
    this.operatorVersion = operatorVersion;
    return this;
  }

  
  @JsonProperty(required = true, value = "operatorVersion")
  public String getOperatorVersion() {
    return operatorVersion;
  }

  @JsonProperty(required = true, value = "operatorVersion")
  public void setOperatorVersion(String operatorVersion) {
    this.operatorVersion = operatorVersion;
  }

  /**
   * The name the operation went by, where it was given one.
   **/
  public OperatorExecution name(String name) {
    this.name = name;
    return this;
  }

  
  @JsonProperty("name")
  public String getName() {
    return name;
  }

  @JsonProperty("name")
  public void setName(String name) {
    this.name = name;
  }

  /**
   * The values of its settings as it ran, its code among them for an operation whose code is written in Texera.
   **/
  public OperatorExecution settings(Map<String, Object> settings) {
    this.settings = settings;
    return this;
  }

  
  @JsonProperty(required = true, value = "settings")
  public Map<String, Object> getSettings() {
    return settings;
  }

  @JsonProperty(required = true, value = "settings")
  public void setSettings(Map<String, Object> settings) {
    this.settings = settings;
  }

  public OperatorExecution putSettingsItem(String key, Object settingsItem) {
    if (this.settings == null) {
      this.settings = new HashMap<>();
    }

    this.settings.put(key, settingsItem);
    return this;
  }

  public OperatorExecution removeSettingsItem(String key) {
    if (this.settings != null) {
      this.settings.remove(key);
    }

    return this;
  }
  /**
   * Whether the execution read the result an earlier one kept of the operation instead of computing it.
   **/
  public OperatorExecution reused(Boolean reused) {
    this.reused = reused;
    return this;
  }

  
  @JsonProperty(required = true, value = "reused")
  public Boolean getReused() {
    return reused;
  }

  @JsonProperty(required = true, value = "reused")
  public void setReused(Boolean reused) {
    this.reused = reused;
  }

  /**
   * How the operation ended: completed, failed or killed. Absent while the execution is under way, and where how it ended could not be read.
   **/
  public OperatorExecution outcome(ExecutionState outcome) {
    this.outcome = outcome;
    return this;
  }

  
  @JsonProperty("outcome")
  public ExecutionState getOutcome() {
    return outcome;
  }

  @JsonProperty("outcome")
  public void setOutcome(ExecutionState outcome) {
    this.outcome = outcome;
  }

  /**
   * What the operation failed with, where it failed.
   **/
  public OperatorExecution error(String error) {
    this.error = error;
    return this;
  }

  
  @JsonProperty("error")
  public String getError() {
    return error;
  }

  @JsonProperty("error")
  public void setError(String error) {
    this.error = error;
  }

  /**
   * When the execution was created.
   **/
  public OperatorExecution startedAt(OffsetDateTime startedAt) {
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
   * When the execution ended; absent while it is under way.
   **/
  public OperatorExecution endedAt(OffsetDateTime endedAt) {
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
   * Who asked for the execution: a person in Texera, or the person the agent asked for it for.
   **/
  public OperatorExecution askedBy(UserRef askedBy) {
    this.askedBy = askedBy;
    return this;
  }

  
  @JsonProperty("askedBy")
  public UserRef getAskedBy() {
    return askedBy;
  }

  @JsonProperty("askedBy")
  public void setAskedBy(UserRef askedBy) {
    this.askedBy = askedBy;
  }

  /**
   * The agent that asked for the execution, by name. Absent for a person&#39;s own.
   **/
  public OperatorExecution agent(String agent) {
    this.agent = agent;
    return this;
  }

  
  @JsonProperty("agent")
  public String getAgent() {
    return agent;
  }

  @JsonProperty("agent")
  public void setAgent(String agent) {
    this.agent = agent;
  }

  /**
   * The chat message the execution answers, where the agent asked for it in a chat.
   **/
  public OperatorExecution askedIn(ExecutionMessage askedIn) {
    this.askedIn = askedIn;
    return this;
  }

  
  @JsonProperty("askedIn")
  public ExecutionMessage getAskedIn() {
    return askedIn;
  }

  @JsonProperty("askedIn")
  public void setAskedIn(ExecutionMessage askedIn) {
    this.askedIn = askedIn;
  }

  /**
   * Who approved the execution, where the agent asked for it and someone was asked.
   **/
  public OperatorExecution approvedBy(UserRef approvedBy) {
    this.approvedBy = approvedBy;
    return this;
  }

  
  @JsonProperty("approvedBy")
  public UserRef getApprovedBy() {
    return approvedBy;
  }

  @JsonProperty("approvedBy")
  public void setApprovedBy(UserRef approvedBy) {
    this.approvedBy = approvedBy;
  }

  /**
   * The computing unit it was executed on, when the caller may see it.
   **/
  public OperatorExecution computingUnit(ResourceRef computingUnit) {
    this.computingUnit = computingUnit;
    return this;
  }

  
  @JsonProperty("computingUnit")
  public ResourceRef getComputingUnit() {
    return computingUnit;
  }

  @JsonProperty("computingUnit")
  public void setComputingUnit(ResourceRef computingUnit) {
    this.computingUnit = computingUnit;
  }

  /**
   * What its Python ran in, for an operation that runs Python.
   **/
  public OperatorExecution environment(ExecutionEnvironment environment) {
    this.environment = environment;
    return this;
  }

  
  @JsonProperty("environment")
  public ExecutionEnvironment getEnvironment() {
    return environment;
  }

  @JsonProperty("environment")
  public void setEnvironment(ExecutionEnvironment environment) {
    this.environment = environment;
  }

  /**
   * What it read, in the order of the version&#39;s reads.
   **/
  public OperatorExecution reads(List<OperatorRead> reads) {
    this.reads = reads;
    return this;
  }

  
  @JsonProperty(required = true, value = "reads")
  public List<OperatorRead> getReads() {
    return reads;
  }

  @JsonProperty(required = true, value = "reads")
  public void setReads(List<OperatorRead> reads) {
    this.reads = reads;
  }

  public OperatorExecution addReadsItem(OperatorRead readsItem) {
    if (this.reads == null) {
      this.reads = new ArrayList<>();
    }

    this.reads.add(readsItem);
    return this;
  }

  public OperatorExecution removeReadsItem(OperatorRead readsItem) {
    if (readsItem != null && this.reads != null) {
      this.reads.remove(readsItem);
    }

    return this;
  }
  /**
   * What each of its output ports gave, in the order of the ports.
   **/
  public OperatorExecution outputs(List<OperatorOutput> outputs) {
    this.outputs = outputs;
    return this;
  }

  
  @JsonProperty(required = true, value = "outputs")
  public List<OperatorOutput> getOutputs() {
    return outputs;
  }

  @JsonProperty(required = true, value = "outputs")
  public void setOutputs(List<OperatorOutput> outputs) {
    this.outputs = outputs;
  }

  public OperatorExecution addOutputsItem(OperatorOutput outputsItem) {
    if (this.outputs == null) {
      this.outputs = new ArrayList<>();
    }

    this.outputs.add(outputsItem);
    return this;
  }

  public OperatorExecution removeOutputsItem(OperatorOutput outputsItem) {
    if (outputsItem != null && this.outputs != null) {
      this.outputs.remove(outputsItem);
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
    OperatorExecution operatorExecution = (OperatorExecution) o;
    return Objects.equals(this.workflow, operatorExecution.workflow) &&
        Objects.equals(this.eid, operatorExecution.eid) &&
        Objects.equals(this.operatorId, operatorExecution.operatorId) &&
        Objects.equals(this.vno, operatorExecution.vno) &&
        Objects.equals(this.operatorType, operatorExecution.operatorType) &&
        Objects.equals(this.operatorVersion, operatorExecution.operatorVersion) &&
        Objects.equals(this.name, operatorExecution.name) &&
        Objects.equals(this.settings, operatorExecution.settings) &&
        Objects.equals(this.reused, operatorExecution.reused) &&
        Objects.equals(this.outcome, operatorExecution.outcome) &&
        Objects.equals(this.error, operatorExecution.error) &&
        Objects.equals(this.startedAt, operatorExecution.startedAt) &&
        Objects.equals(this.endedAt, operatorExecution.endedAt) &&
        Objects.equals(this.askedBy, operatorExecution.askedBy) &&
        Objects.equals(this.agent, operatorExecution.agent) &&
        Objects.equals(this.askedIn, operatorExecution.askedIn) &&
        Objects.equals(this.approvedBy, operatorExecution.approvedBy) &&
        Objects.equals(this.computingUnit, operatorExecution.computingUnit) &&
        Objects.equals(this.environment, operatorExecution.environment) &&
        Objects.equals(this.reads, operatorExecution.reads) &&
        Objects.equals(this.outputs, operatorExecution.outputs);
  }

  @Override
  public int hashCode() {
    return Objects.hash(workflow, eid, operatorId, vno, operatorType, operatorVersion, name, settings, reused, outcome, error, startedAt, endedAt, askedBy, agent, askedIn, approvedBy, computingUnit, environment, reads, outputs);
  }

  @Override
  public String toString() {
    StringBuilder sb = new StringBuilder();
    sb.append("class OperatorExecution {\n");
    
    sb.append("    workflow: ").append(toIndentedString(workflow)).append("\n");
    sb.append("    eid: ").append(toIndentedString(eid)).append("\n");
    sb.append("    operatorId: ").append(toIndentedString(operatorId)).append("\n");
    sb.append("    vno: ").append(toIndentedString(vno)).append("\n");
    sb.append("    operatorType: ").append(toIndentedString(operatorType)).append("\n");
    sb.append("    operatorVersion: ").append(toIndentedString(operatorVersion)).append("\n");
    sb.append("    name: ").append(toIndentedString(name)).append("\n");
    sb.append("    settings: ").append(toIndentedString(settings)).append("\n");
    sb.append("    reused: ").append(toIndentedString(reused)).append("\n");
    sb.append("    outcome: ").append(toIndentedString(outcome)).append("\n");
    sb.append("    error: ").append(toIndentedString(error)).append("\n");
    sb.append("    startedAt: ").append(toIndentedString(startedAt)).append("\n");
    sb.append("    endedAt: ").append(toIndentedString(endedAt)).append("\n");
    sb.append("    askedBy: ").append(toIndentedString(askedBy)).append("\n");
    sb.append("    agent: ").append(toIndentedString(agent)).append("\n");
    sb.append("    askedIn: ").append(toIndentedString(askedIn)).append("\n");
    sb.append("    approvedBy: ").append(toIndentedString(approvedBy)).append("\n");
    sb.append("    computingUnit: ").append(toIndentedString(computingUnit)).append("\n");
    sb.append("    environment: ").append(toIndentedString(environment)).append("\n");
    sb.append("    reads: ").append(toIndentedString(reads)).append("\n");
    sb.append("    outputs: ").append(toIndentedString(outputs)).append("\n");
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
