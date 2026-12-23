// Generated from the Texera API contract (api/) by openapi-generator. Do not edit.
package org.apache.texera.catalog.api;

import org.apache.texera.catalog.model.Error;
import org.apache.texera.catalog.model.OperatorExecutionHistory;
import org.apache.texera.catalog.model.OperatorExecutionPage;
import jakarta.ws.rs.*;
import java.util.List;
import java.util.Map;

/**
 * The OperatorExecutions routes of the Texera API, for a JAX-RS resource to implement.
 */
@Path("/")
public interface OperatorExecutionsApi {

    /**
     * The history of what an operation made in an execution: its record, then, for each result it read, the record of the operation that made the rows it read, in that execution or in the earlier one whose kept result it reused, and so on, run by run, back to the versions of datasets and models it began from. Each record is there once, before those of what it read. A record the caller may not read, of an execution they did not create of a workflow they were not given access to, is left out, and the read that names it stays. The caller must be able to read the execution asked for.
     *
     * <p>{@code GET /v1/workflows/{rid}/executions/{eid}/operators/{operatorId}/history}, which asks {@code read} of the caller.
     * Agents have it as the MCP tool {@code get_operator_execution_history}.
     *
     * @param rid The rid of the workflow.
     * @param eid The id of the execution.
     * @param operatorId The operation's id in the workflow.
     */
    @GET
    @Path("/v1/workflows/{rid}/executions/{eid}/operators/{operatorId}/history")
    @Produces({ "application/json" })
    OperatorExecutionHistory getOperatorExecutionHistory(
        @PathParam("rid") Integer rid,
        @PathParam("eid") Integer eid,
        @PathParam("operatorId") String operatorId
    );

    /**
     * The executions of an operation of a workflow, newest first, each with what it recorded of the operation: all of them for whoever owns the workflow or was given access to it, and only their own for anyone else who may read it. The words of the chat message an execution answers reach only a caller who may read the chat.
     *
     * <p>{@code GET /v1/workflows/{rid}/operators/{operatorId}/executions}, which asks {@code read} of the caller.
     * Agents have it as the MCP tool {@code list_operator_executions}.
     *
     * @param rid The rid of the workflow.
     * @param operatorId The operation's id in the workflow.
     * @param limit The most items to answer with.
     * @param cursor Where the page starts: the `nextCursor` of the page before it. Left out for the first page.
     */
    @GET
    @Path("/v1/workflows/{rid}/operators/{operatorId}/executions")
    @Produces({ "application/json" })
    OperatorExecutionPage listOperatorExecutions(
        @PathParam("rid") Integer rid,
        @PathParam("operatorId") String operatorId,
        @QueryParam("limit") Integer limit,
        @QueryParam("cursor") String cursor
    );
}
