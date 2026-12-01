// Generated from the Texera API contract (api/) by openapi-generator. Do not edit.
package org.apache.texera.catalog.model;

import java.time.OffsetDateTime;
import org.apache.texera.catalog.model.AccessLevel;
import org.apache.texera.catalog.model.ExternalProvider;
import org.apache.texera.catalog.model.Resource;
import org.apache.texera.catalog.model.ResourceKind;
import org.apache.texera.catalog.model.ResourceRef;
import org.apache.texera.catalog.model.UserRef;

import java.util.Objects;
import com.fasterxml.jackson.annotation.JsonProperty;
import com.fasterxml.jackson.annotation.JsonCreator;
import com.fasterxml.jackson.annotation.JsonValue;
import com.fasterxml.jackson.annotation.JsonTypeName;



@JsonTypeName("ExternalResource")

public class ExternalResource extends Resource  {
  private ExternalProvider provider;
  private String url;
  private String revision;
  private String ref;
  private Integer fileCount;

  public ExternalResource() {
  }

  @JsonCreator
  public ExternalResource(
    @JsonProperty(required = true, value = "provider") ExternalProvider provider,
    @JsonProperty(required = true, value = "url") String url,
    @JsonProperty(required = true, value = "revision") String revision,
    @JsonProperty(required = true, value = "fileCount") Integer fileCount,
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
    this.provider = provider;
    this.url = url;
    this.revision = revision;
    this.fileCount = fileCount;
  }

  /**
   **/
  public ExternalResource provider(ExternalProvider provider) {
    this.provider = provider;
    return this;
  }

  
  @JsonProperty(required = true, value = "provider")
  public ExternalProvider getProvider() {
    return provider;
  }

  @JsonProperty(required = true, value = "provider")
  public void setProvider(ExternalProvider provider) {
    this.provider = provider;
  }

  /**
   * Its address, as a person opens it: https://github.com/&lt;owner&gt;/&lt;repository&gt;.
   **/
  public ExternalResource url(String url) {
    this.url = url;
    return this;
  }

  
  @JsonProperty(required = true, value = "url")
  public String getUrl() {
    return url;
  }

  @JsonProperty(required = true, value = "url")
  public void setUrl(String url) {
    this.url = url;
  }

  /**
   * The revision it is pinned at: a commit, for a repository. Whatever Texera reads of it is read at this revision.
   **/
  public ExternalResource revision(String revision) {
    this.revision = revision;
    return this;
  }

  
  @JsonProperty(required = true, value = "revision")
  public String getRevision() {
    return revision;
  }

  @JsonProperty(required = true, value = "revision")
  public void setRevision(String revision) {
    this.revision = revision;
  }

  /**
   * The branch or tag whose head the revision was when it was added.
   **/
  public ExternalResource ref(String ref) {
    this.ref = ref;
    return this;
  }

  
  @JsonProperty("ref")
  public String getRef() {
    return ref;
  }

  @JsonProperty("ref")
  public void setRef(String ref) {
    this.ref = ref;
  }

  /**
   * How many files it holds at its revision.
   **/
  public ExternalResource fileCount(Integer fileCount) {
    this.fileCount = fileCount;
    return this;
  }

  
  @JsonProperty(required = true, value = "fileCount")
  public Integer getFileCount() {
    return fileCount;
  }

  @JsonProperty(required = true, value = "fileCount")
  public void setFileCount(Integer fileCount) {
    this.fileCount = fileCount;
  }


  @Override
  public boolean equals(Object o) {
    if (this == o) {
      return true;
    }
    if (o == null || getClass() != o.getClass()) {
      return false;
    }
    ExternalResource externalResource = (ExternalResource) o;
    return Objects.equals(this.provider, externalResource.provider) &&
        Objects.equals(this.url, externalResource.url) &&
        Objects.equals(this.revision, externalResource.revision) &&
        Objects.equals(this.ref, externalResource.ref) &&
        Objects.equals(this.fileCount, externalResource.fileCount) &&
        super.equals(o);
  }

  @Override
  public int hashCode() {
    return Objects.hash(provider, url, revision, ref, fileCount, super.hashCode());
  }

  @Override
  public String toString() {
    StringBuilder sb = new StringBuilder();
    sb.append("class ExternalResource {\n");
    sb.append("    ").append(toIndentedString(super.toString())).append("\n");
    sb.append("    provider: ").append(toIndentedString(provider)).append("\n");
    sb.append("    url: ").append(toIndentedString(url)).append("\n");
    sb.append("    revision: ").append(toIndentedString(revision)).append("\n");
    sb.append("    ref: ").append(toIndentedString(ref)).append("\n");
    sb.append("    fileCount: ").append(toIndentedString(fileCount)).append("\n");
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
