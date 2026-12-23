// Generated from the Texera API contract (api/) by openapi-generator. Do not edit.
package org.apache.texera.catalog.api;

import org.apache.texera.catalog.model.AgentMode;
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
     * Execute a workflow as it stands on a computing unit, and wait a short while for the execution to end. The caller must be able to read the workflow and to use the unit. An execution that an agent asks for in manual mode waits until a person approves it, the caller or anyone who may change the workflow, and then executes the workflow as it stood when it was asked for.
     *
     * <p>{@code POST /v1/workflows/{rid}/executions}, which asks {@code read} of the caller.
     * Agents have it as the MCP tool {@code execute_workflow}.
     *
     * @param rid The rid of the workflow.
     * @param executeWorkflow The body of the request.
     * @param texeraConversation The rid of the conversation the request is made for, when it is made for one: a resource the request creates is recorded as made in that conversation, and one it reads as read by it.
     * @param texeraAgent The name of the agent, as people see it among those at work on a workflow and beside what it did.
     * @param texeraAgentMode The mode the agent works in. Left out, manual.
     * @param texeraMessage The message of the conversation that the agent answers, by its place in the conversation, starting at 1.
     */
    @POST
    @Path("/v1/workflows/{rid}/executions")
    @Consumes({ "application/json" })
    @Produces({ "application/json" })
    Execution executeWorkflow(
        @PathParam("rid") Integer rid,
        ExecuteWorkflow executeWorkflow,
        @HeaderParam("Texera-Conversation") Integer texeraConversation,
        @HeaderParam("Texera-Agent") String texeraAgent,
        @HeaderParam("Texera-Agent-Mode") AgentMode texeraAgentMode,
        @HeaderParam("Texera-Message") Integer texeraMessage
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
     * @param texeraConversation The rid of the conversation the request is made for, when it is made for one: a resource the request creates is recorded as made in that conversation, and one it reads as read by it.
     * @param texeraAgent The name of the agent, as people see it among those at work on a workflow and beside what it did.
     * @param texeraAgentMode The mode the agent works in. Left out, manual.
     * @param texeraMessage The message of the conversation that the agent answers, by its place in the conversation, starting at 1.
     */
    @GET
    @Path("/v1/workflows/{rid}/executions/{eid}")
    @Produces({ "application/json" })
    Execution getExecution(
        @PathParam("rid") Integer rid,
        @PathParam("eid") Integer eid,
        @QueryParam("waitSeconds") Integer waitSeconds,
        @HeaderParam("Texera-Conversation") Integer texeraConversation,
        @HeaderParam("Texera-Agent") String texeraAgent,
        @HeaderParam("Texera-Agent-Mode") AgentMode texeraAgentMode,
        @HeaderParam("Texera-Message") Integer texeraMessage
    );

    /**
     * Read a page of a result that an execution kept. The caller must have started the execution, or be able to use the computing unit it was executed on.
     *
     * <p>{@code GET /v1/workflows/{rid}/executions/{eid}/results/{result}}, which asks {@code read} of the caller.
     * Agents have it as the MCP tool {@code read_execution_result}.
     *
     * @param rid The rid of the workflow.
     * @param eid The id of the execution.
     * @param result The result, by its id on the workflow.
     * @param page Which page of the rows, from 1. Left out, the first.
     * @param limit How many rows a page has, at most 200. Left out, 20.
     * @param texeraConversation The rid of the conversation the request is made for, when it is made for one: a resource the request creates is recorded as made in that conversation, and one it reads as read by it.
     * @param texeraAgent The name of the agent, as people see it among those at work on a workflow and beside what it did.
     * @param texeraAgentMode The mode the agent works in. Left out, manual.
     * @param texeraMessage The message of the conversation that the agent answers, by its place in the conversation, starting at 1.
     */
    @GET
    @Path("/v1/workflows/{rid}/executions/{eid}/results/{result}")
    @Produces({ "application/json" })
    ExecutionResult readExecutionResult(
        @PathParam("rid") Integer rid,
        @PathParam("eid") Integer eid,
        @PathParam("result") String result,
        @QueryParam("page") Integer page,
        @QueryParam("limit") Integer limit,
        @HeaderParam("Texera-Conversation") Integer texeraConversation,
        @HeaderParam("Texera-Agent") String texeraAgent,
        @HeaderParam("Texera-Agent-Mode") AgentMode texeraAgentMode,
        @HeaderParam("Texera-Message") Integer texeraMessage
    );
}
