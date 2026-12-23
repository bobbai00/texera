// Generated from the Texera API contract (api/) by openapi-generator. Do not edit.
package org.apache.texera.catalog.api;

import org.apache.texera.catalog.model.AgentMode;
import org.apache.texera.catalog.model.EditedWorkflow;
import org.apache.texera.catalog.model.Error;
import org.apache.texera.catalog.model.WorkflowEdit;
import org.apache.texera.catalog.model.WorkflowGraph;
import jakarta.ws.rs.*;
import java.util.List;
import java.util.Map;

/**
 * The WorkflowGraphs routes of the Texera API, for a JAX-RS resource to implement.
 */
@Path("/")
public interface WorkflowGraphsApi {

    /**
     * Change a workflow with one batch: operations to write, new ones and changes to ones it has, each with what it reads, and what to delete. The batch is checked as a whole and made as one change, which everyone who has the workflow open sees at once, and is saved before the answer. A batch with a mistake changes nothing, and the refusal names every mistake.
     *
     * <p>{@code PATCH /v1/workflows/{rid}/graph}, which asks {@code write} of the caller.
     * Agents have it as the MCP tool {@code edit_workflow}.
     *
     * @param rid The rid of the workflow.
     * @param workflowEdit The body of the request.
     * @param texeraConversation The rid of the conversation the request is made for, when it is made for one: a resource the request creates is recorded as made in that conversation, and one it reads as read by it.
     * @param texeraAgent The name of the agent, as people see it among those at work on a workflow and beside what it did.
     * @param texeraAgentMode The mode the agent works in. Left out, manual.
     * @param texeraMessage The message of the conversation that the agent answers, by its place in the conversation, starting at 1.
     */
    @PATCH
    @Path("/v1/workflows/{rid}/graph")
    @Consumes({ "application/json" })
    @Produces({ "application/json" })
    EditedWorkflow editWorkflow(
        @PathParam("rid") Integer rid,
        WorkflowEdit workflowEdit,
        @HeaderParam("Texera-Conversation") Integer texeraConversation,
        @HeaderParam("Texera-Agent") String texeraAgent,
        @HeaderParam("Texera-Agent-Mode") AgentMode texeraAgentMode,
        @HeaderParam("Texera-Message") Integer texeraMessage
    );

    /**
     * Read a workflow as it is being edited: the resources on it, and each operation with its settings, what it reads, what it makes and what is wrong with it.
     *
     * <p>{@code GET /v1/workflows/{rid}/graph}, which asks {@code read} of the caller.
     * Agents have it as the MCP tool {@code get_workflow}.
     *
     * @param rid The rid of the workflow.
     * @param texeraConversation The rid of the conversation the request is made for, when it is made for one: a resource the request creates is recorded as made in that conversation, and one it reads as read by it.
     * @param texeraAgent The name of the agent, as people see it among those at work on a workflow and beside what it did.
     * @param texeraAgentMode The mode the agent works in. Left out, manual.
     * @param texeraMessage The message of the conversation that the agent answers, by its place in the conversation, starting at 1.
     */
    @GET
    @Path("/v1/workflows/{rid}/graph")
    @Produces({ "application/json" })
    WorkflowGraph getWorkflowGraph(
        @PathParam("rid") Integer rid,
        @HeaderParam("Texera-Conversation") Integer texeraConversation,
        @HeaderParam("Texera-Agent") String texeraAgent,
        @HeaderParam("Texera-Agent-Mode") AgentMode texeraAgentMode,
        @HeaderParam("Texera-Message") Integer texeraMessage
    );
}
