// Generated from the Texera API contract (api/) by openapi-generator. Do not edit.
package org.apache.texera.catalog.model;

import java.time.OffsetDateTime;
import org.apache.texera.catalog.model.AccessLevel;
import org.apache.texera.catalog.model.EnvironmentVersion;
import org.apache.texera.catalog.model.Resource;
import org.apache.texera.catalog.model.ResourceKind;
import org.apache.texera.catalog.model.ResourceRef;
import org.apache.texera.catalog.model.UserRef;

import java.util.Objects;
import com.fasterxml.jackson.annotation.JsonProperty;
import com.fasterxml.jackson.annotation.JsonCreator;
import com.fasterxml.jackson.annotation.JsonValue;
import com.fasterxml.jackson.annotation.JsonTypeName;



@JsonTypeName("Environment")

public class Environment extends Resource  {
  private String builtinKey;
  private EnvironmentVersion latest;

  public Environment() {
  }

  @JsonCreator
  public Environment(
    @JsonProperty(required = true, value = "latest") EnvironmentVersion latest,
    @JsonProperty(required = true, value = "rid") Integer rid,
    @JsonProperty(required = true, value = "kind") ResourceKind kind,
    @JsonProperty(required = true, value = "name") String name,
    @JsonProperty(required = true, value = "creationTime") OffsetDateTime creationTime,
    @JsonProperty(required = true, value = "owner") UserRef owner,
    @JsonProperty(required = true, value = "isPublic") Boolean isPublic,
    @JsonProperty(required = true, value = "accessLevel") AccessLevel accessLevel
  ) {
    super(
      rid,
      kind,
      name,
      creationTime,
      owner,
      isPublic,
      accessLevel
    );
    this.latest = latest;
  }

  /**
   * The key of an environment that comes with Texera: &#x60;default&#x60;, &#x60;plotting&#x60;, &#x60;scikit-learn&#x60;, &#x60;hugging-face&#x60;, &#x60;reddit&#x60;. Absent for one a user made. Every signed-in user may read a built-in environment, and only an administrator adds a version to it.
   **/
  public Environment builtinKey(String builtinKey) {
    this.builtinKey = builtinKey;
    return this;
  }

  
  @JsonProperty("builtinKey")
  public String getBuiltinKey() {
    return builtinKey;
  }

  @JsonProperty("builtinKey")
  public void setBuiltinKey(String builtinKey) {
    this.builtinKey = builtinKey;
  }

  /**
   * Its newest version.
   **/
  public Environment latest(EnvironmentVersion latest) {
    this.latest = latest;
    return this;
  }

  
  @JsonProperty(required = true, value = "latest")
  public EnvironmentVersion getLatest() {
    return latest;
  }

  @JsonProperty(required = true, value = "latest")
  public void setLatest(EnvironmentVersion latest) {
    this.latest = latest;
  }


  @Override
  public boolean equals(Object o) {
    if (this == o) {
      return true;
    }
    if (o == null || getClass() != o.getClass()) {
      return false;
    }
    Environment environment = (Environment) o;
    return Objects.equals(this.builtinKey, environment.builtinKey) &&
        Objects.equals(this.latest, environment.latest) &&
        super.equals(o);
  }

  @Override
  public int hashCode() {
    return Objects.hash(builtinKey, latest, super.hashCode());
  }

  @Override
  public String toString() {
    StringBuilder sb = new StringBuilder();
    sb.append("class Environment {\n");
    sb.append("    ").append(toIndentedString(super.toString())).append("\n");
    sb.append("    builtinKey: ").append(toIndentedString(builtinKey)).append("\n");
    sb.append("    latest: ").append(toIndentedString(latest)).append("\n");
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
