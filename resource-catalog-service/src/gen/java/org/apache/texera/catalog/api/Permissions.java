// Generated from the Texera API contract (api/) by api/scripts/generate-tables.ts. Do not edit.
package org.apache.texera.catalog.api;

import java.util.Collections;
import java.util.LinkedHashMap;
import java.util.Map;

/**
 * The least each operation of the Texera API asks of the caller, as the contract says with x-texera-permission.
 * An operation may itself ask more of some requests.
 */
public final class Permissions {

  /** The least an operation asks of the caller. */
  public enum Permission {
    /** Any signed-in user. The answer holds only what they may read. */
    LIST("list"),

    /** At least READ on the resource that the path names. */
    READ("read"),

    /** At least WRITE on the resource that the path names. */
    WRITE("write"),

    /** OWN on the resource that the path names. */
    OWN("own"),

    /** Any signed-in user. */
    SELF("self");

    private final String value;

    Permission(String value) {
      this.value = value;
    }

    /** The permission as the contract writes it. */
    public String value() {
      return value;
    }
  }

  /**
   * The permission of each operation by its operationId, which is also the name of its method in the generated
   * interfaces.
   */
  public static final Map<String, Permission> BY_OPERATION;

  /**
   * The permission of each operation by its HTTP method and path, as in "GET /v1/resources/{rid}": the method's
   * annotation and the value of its {@code @Path}.
   */
  public static final Map<String, Permission> BY_ROUTE;

  static {
    Map<String, Permission> byOperation = new LinkedHashMap<>();
    byOperation.put("addExternalResource", Permission.SELF);
    byOperation.put("appendMessages", Permission.WRITE);
    byOperation.put("createConversation", Permission.SELF);
    byOperation.put("createEnvironment", Permission.SELF);
    byOperation.put("createEnvironmentVersion", Permission.WRITE);
    byOperation.put("createProject", Permission.SELF);
    byOperation.put("deleteConversation", Permission.OWN);
    byOperation.put("deleteEnvironment", Permission.OWN);
    byOperation.put("deleteExternalResource", Permission.OWN);
    byOperation.put("deleteResource", Permission.OWN);
    byOperation.put("editWorkflow", Permission.WRITE);
    byOperation.put("evaluateAccess", Permission.SELF);
    byOperation.put("executeWorkflow", Permission.READ);
    byOperation.put("findUser", Permission.SELF);
    byOperation.put("getConversation", Permission.READ);
    byOperation.put("getConversationResources", Permission.READ);
    byOperation.put("getCurrentUser", Permission.SELF);
    byOperation.put("getEnvironment", Permission.READ);
    byOperation.put("getEnvironmentVersion", Permission.READ);
    byOperation.put("getExecution", Permission.READ);
    byOperation.put("getExternalResource", Permission.READ);
    byOperation.put("getLineage", Permission.READ);
    byOperation.put("getOperatorExecutionHistory", Permission.READ);
    byOperation.put("getOperatorSchemas", Permission.LIST);
    byOperation.put("getResource", Permission.READ);
    byOperation.put("getResourceOfKind", Permission.READ);
    byOperation.put("getVersion", Permission.READ);
    byOperation.put("getWorkflowGraph", Permission.READ);
    byOperation.put("grantAccess", Permission.WRITE);
    byOperation.put("listAccess", Permission.READ);
    byOperation.put("listConversations", Permission.LIST);
    byOperation.put("listEnvironmentVersions", Permission.READ);
    byOperation.put("listEnvironments", Permission.LIST);
    byOperation.put("listExternalResourceFiles", Permission.READ);
    byOperation.put("listExternalResources", Permission.LIST);
    byOperation.put("listMessages", Permission.READ);
    byOperation.put("listOperatorExecutions", Permission.READ);
    byOperation.put("listOperatorTypes", Permission.LIST);
    byOperation.put("listProjects", Permission.LIST);
    byOperation.put("listResources", Permission.LIST);
    byOperation.put("listVersions", Permission.READ);
    byOperation.put("moveEnvironmentToProject", Permission.OWN);
    byOperation.put("moveToProject", Permission.OWN);
    byOperation.put("readExecutionResult", Permission.READ);
    byOperation.put("readExternalResourceFile", Permission.READ);
    byOperation.put("recordRead", Permission.WRITE);
    byOperation.put("removeEnvironmentFromProject", Permission.OWN);
    byOperation.put("removeFromProject", Permission.OWN);
    byOperation.put("revokeAccess", Permission.READ);
    byOperation.put("searchResources", Permission.LIST);
    byOperation.put("updateConversation", Permission.WRITE);
    byOperation.put("updateEnvironment", Permission.WRITE);
    byOperation.put("updateExternalResource", Permission.WRITE);
    byOperation.put("updateResource", Permission.WRITE);
    BY_OPERATION = Collections.unmodifiableMap(byOperation);

    Map<String, Permission> byRoute = new LinkedHashMap<>();
    byRoute.put("POST /v1/access/evaluation", Permission.SELF);
    byRoute.put("GET /v1/conversations", Permission.LIST);
    byRoute.put("POST /v1/conversations", Permission.SELF);
    byRoute.put("GET /v1/conversations/{rid}", Permission.READ);
    byRoute.put("PATCH /v1/conversations/{rid}", Permission.WRITE);
    byRoute.put("DELETE /v1/conversations/{rid}", Permission.OWN);
    byRoute.put("GET /v1/conversations/{rid}/messages", Permission.READ);
    byRoute.put("POST /v1/conversations/{rid}/messages", Permission.WRITE);
    byRoute.put("POST /v1/conversations/{rid}/reads", Permission.WRITE);
    byRoute.put("GET /v1/conversations/{rid}/resources", Permission.READ);
    byRoute.put("GET /v1/environments", Permission.LIST);
    byRoute.put("POST /v1/environments", Permission.SELF);
    byRoute.put("GET /v1/environments/{rid}", Permission.READ);
    byRoute.put("PATCH /v1/environments/{rid}", Permission.WRITE);
    byRoute.put("DELETE /v1/environments/{rid}", Permission.OWN);
    byRoute.put("PUT /v1/environments/{rid}/project", Permission.OWN);
    byRoute.put("DELETE /v1/environments/{rid}/project", Permission.OWN);
    byRoute.put("GET /v1/environments/{rid}/versions", Permission.READ);
    byRoute.put("POST /v1/environments/{rid}/versions", Permission.WRITE);
    byRoute.put("GET /v1/environments/{rid}/versions/{vno}", Permission.READ);
    byRoute.put("GET /v1/external-resources", Permission.LIST);
    byRoute.put("POST /v1/external-resources", Permission.SELF);
    byRoute.put("GET /v1/external-resources/{rid}", Permission.READ);
    byRoute.put("PATCH /v1/external-resources/{rid}", Permission.WRITE);
    byRoute.put("DELETE /v1/external-resources/{rid}", Permission.OWN);
    byRoute.put("GET /v1/external-resources/{rid}/file", Permission.READ);
    byRoute.put("GET /v1/external-resources/{rid}/files", Permission.READ);
    byRoute.put("GET /v1/operator-schemas", Permission.LIST);
    byRoute.put("GET /v1/operator-types", Permission.LIST);
    byRoute.put("GET /v1/projects", Permission.LIST);
    byRoute.put("POST /v1/projects", Permission.SELF);
    byRoute.put("GET /v1/resources", Permission.LIST);
    byRoute.put("GET /v1/resources/{rid}", Permission.READ);
    byRoute.put("GET /v1/resources/{rid}/lineage", Permission.READ);
    byRoute.put("GET /v1/users", Permission.SELF);
    byRoute.put("GET /v1/users/me", Permission.SELF);
    byRoute.put("POST /v1/workflows/{rid}/executions", Permission.READ);
    byRoute.put("GET /v1/workflows/{rid}/executions/{eid}", Permission.READ);
    byRoute.put("GET /v1/workflows/{rid}/executions/{eid}/operators/{operatorId}/history", Permission.READ);
    byRoute.put("GET /v1/workflows/{rid}/executions/{eid}/results/{result}", Permission.READ);
    byRoute.put("GET /v1/workflows/{rid}/graph", Permission.READ);
    byRoute.put("PATCH /v1/workflows/{rid}/graph", Permission.WRITE);
    byRoute.put("GET /v1/workflows/{rid}/operators/{operatorId}/executions", Permission.READ);
    byRoute.put("GET /v1/{kind}", Permission.LIST);
    byRoute.put("GET /v1/{kind}/{rid}", Permission.READ);
    byRoute.put("PATCH /v1/{kind}/{rid}", Permission.WRITE);
    byRoute.put("DELETE /v1/{kind}/{rid}", Permission.OWN);
    byRoute.put("GET /v1/{kind}/{rid}/access", Permission.READ);
    byRoute.put("PUT /v1/{kind}/{rid}/access/{uid}", Permission.WRITE);
    byRoute.put("DELETE /v1/{kind}/{rid}/access/{uid}", Permission.READ);
    byRoute.put("PUT /v1/{kind}/{rid}/project", Permission.OWN);
    byRoute.put("DELETE /v1/{kind}/{rid}/project", Permission.OWN);
    byRoute.put("GET /v1/{kind}/{rid}/versions", Permission.READ);
    byRoute.put("GET /v1/{kind}/{rid}/versions/{vno}", Permission.READ);
    BY_ROUTE = Collections.unmodifiableMap(byRoute);
  }

  private Permissions() {}
}
