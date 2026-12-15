// Generated from the Texera API contract (api/) by openapi-generator. Do not edit.
package org.apache.texera.catalog.api;

import org.apache.texera.catalog.model.Error;
import org.apache.texera.catalog.model.ExecuteWorkflow;
import org.apache.texera.catalog.model.Execution;
import org.apache.texera.catalog.model.ExecutionResult;
import jakarta.ws.rs.*;
import java.util.List;
import java.util.Map;

/**
 * The Executions routes of the Texera API, for a JAX-RS resource to implement.
 */
@Path("/")
public interface ExecutionsApi {

    /**
     * Execute a workflow as it stands on a computing unit, and wait a short while for the execution to end. The caller must be able to read the workflow and to use the unit.
     *
     * <p>{@code POST /v1/workflows/{rid}/executions}, which asks {@code read} of the caller.
     * Agents have it as the MCP tool {@code execute_workflow}.
     *
     * @param rid The rid of the workflow.
     * @param executeWorkflow The body of the request.
     */
    @POST
    @Path("/v1/workflows/{rid}/executions")
    @Consumes({ "application/json" })
    @Produces({ "application/json" })
    Execution executeWorkflow(
        @PathParam("rid") Integer rid,
        ExecuteWorkflow executeWorkflow
    );

    /**
     * Read an execution of a workflow as it stands, waiting a while for it to end where the request asks for that.
     *
     * <p>{@code GET /v1/workflows/{rid}/executions/{eid}}, which asks {@code read} of the caller.
     * Agents have it as the MCP tool {@code get_execution}.
     *
     * @param rid The rid of the workflow.
     * @param eid The id of the execution.
     * @param waitSeconds How many seconds to wait for the execution to end or to be paused before answering, from 0 to 50. Left out, it answers at once.
     */
    @GET
    @Path("/v1/workflows/{rid}/executions/{eid}")
    @Produces({ "application/json" })
    Execution getExecution(
        @PathParam("rid") Integer rid,
        @PathParam("eid") Integer eid,
        @QueryParam("waitSeconds") Integer waitSeconds
    );

    /**
     * Read a page of the result an operator kept in an execution. The caller must have started the execution, or be able to use the computing unit it was executed on.
     *
     * <p>{@code GET /v1/workflows/{rid}/executions/{eid}/operators/{operatorId}/result}, which asks {@code read} of the caller.
     * Agents have it as the MCP tool {@code read_execution_result}.
     *
     * @param rid The rid of the workflow.
     * @param eid The id of the execution.
     * @param operatorId The operator's id in the workflow, as an execution names it.
     * @param page Which page of the rows, from 1. Left out, the first.
     * @param limit How many rows a page has, at most 200. Left out, 20.
     */
    @GET
    @Path("/v1/workflows/{rid}/executions/{eid}/operators/{operatorId}/result")
    @Produces({ "application/json" })
    ExecutionResult readExecutionResult(
        @PathParam("rid") Integer rid,
        @PathParam("eid") Integer eid,
        @PathParam("operatorId") String operatorId,
        @QueryParam("page") Integer page,
        @QueryParam("limit") Integer limit
    );
}
