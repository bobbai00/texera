// Generated from the Texera API contract (api/) by openapi-generator. Do not edit.
package org.apache.texera.catalog.api;

import org.apache.texera.catalog.model.AppendMessages;
import org.apache.texera.catalog.model.Conversation;
import org.apache.texera.catalog.model.ConversationPage;
import org.apache.texera.catalog.model.ConversationResources;
import org.apache.texera.catalog.model.CreateConversation;
import org.apache.texera.catalog.model.Error;
import org.apache.texera.catalog.model.MessagePage;
import org.apache.texera.catalog.model.RecordRead;
import org.apache.texera.catalog.model.UpdateConversation;
import jakarta.ws.rs.*;
import java.util.List;
import java.util.Map;

/**
 * The Conversations routes of the Texera API, for a JAX-RS resource to implement.
 */
@Path("/")
public interface ConversationsApi {

    /**
     * Append messages to a conversation. The answer holds only the messages appended, as they were stored.
     *
     * <p>{@code POST /v1/conversations/{rid}/messages}, which asks {@code write} of the caller.
     *
     * @param rid The rid of the conversation.
     * @param appendMessages The body of the request.
     */
    @POST
    @Path("/v1/conversations/{rid}/messages")
    @Consumes({ "application/json" })
    @Produces({ "application/json" })
    MessagePage appendMessages(
        @PathParam("rid") Integer rid,
        AppendMessages appendMessages
    );

    /**
     * Start a conversation, which the caller owns.
     *
     * <p>{@code POST /v1/conversations}, which asks {@code self} of the caller.
     *
     * @param createConversation The body of the request.
     * @param texeraConversation The rid of the conversation the request is made for, when it is made for one: a resource the request creates is recorded as made in that conversation, or in the session the conversation was started in, and one it reads as read by it.
     * @param texeraProject The rid of the project a resource the request creates goes into, which the caller must be able to write in. Left out, it goes into the project of the conversation the request is made for, if that is in one, and otherwise into none.
     */
    @POST
    @Path("/v1/conversations")
    @Consumes({ "application/json" })
    @Produces({ "application/json" })
    Conversation createConversation(
        CreateConversation createConversation,
        @HeaderParam("Texera-Conversation") Integer texeraConversation,
        @HeaderParam("Texera-Project") Integer texeraProject
    );

    /**
     * Delete a conversation, with its messages.
     *
     * <p>{@code DELETE /v1/conversations/{rid}}, which asks {@code own} of the caller.
     *
     * @param rid The rid of the conversation.
     */
    @DELETE
    @Path("/v1/conversations/{rid}")
    @Produces({ "application/json" })
    void deleteConversation(
        @PathParam("rid") Integer rid
    );

    /**
     * Read one conversation.
     *
     * <p>{@code GET /v1/conversations/{rid}}, which asks {@code read} of the caller.
     *
     * @param rid The rid of the conversation.
     */
    @GET
    @Path("/v1/conversations/{rid}")
    @Produces({ "application/json" })
    Conversation getConversation(
        @PathParam("rid") Integer rid
    );

    /**
     * Read what a conversation made and what it read.
     *
     * <p>{@code GET /v1/conversations/{rid}/resources}, which asks {@code read} of the caller.
     * Agents have it as the MCP tool {@code get_conversation_resources}.
     *
     * @param rid The rid of the conversation.
     */
    @GET
    @Path("/v1/conversations/{rid}/resources")
    @Produces({ "application/json" })
    ConversationResources getConversationResources(
        @PathParam("rid") Integer rid
    );

    /**
     * List the conversations the caller may read, the one with the newest activity first.
     *
     * <p>{@code GET /v1/conversations}, which asks {@code list} of the caller.
     *
     * @param workflow Only the conversations about one workflow: the rid of that workflow.
     * @param project Only the conversations in one project: the rid of that project.
     * @param limit The most items to answer with.
     * @param cursor Where the page starts: the `nextCursor` of the page before it. Left out for the first page.
     */
    @GET
    @Path("/v1/conversations")
    @Produces({ "application/json" })
    ConversationPage listConversations(
        @QueryParam("workflow") Integer workflow,
        @QueryParam("project") Integer project,
        @QueryParam("limit") Integer limit,
        @QueryParam("cursor") String cursor
    );

    /**
     * Read the messages of a conversation, in their order.
     *
     * <p>{@code GET /v1/conversations/{rid}/messages}, which asks {@code read} of the caller.
     *
     * @param rid The rid of the conversation.
     * @param after Only the messages after this seq. Left out for all of them.
     * @param limit The most messages to answer with.
     */
    @GET
    @Path("/v1/conversations/{rid}/messages")
    @Produces({ "application/json" })
    MessagePage listMessages(
        @PathParam("rid") Integer rid,
        @QueryParam("after") Integer after,
        @QueryParam("limit") Integer limit
    );

    /**
     * Record that a conversation read a resource.
     *
     * <p>{@code POST /v1/conversations/{rid}/reads}, which asks {@code write} of the caller.
     *
     * @param rid The rid of the conversation.
     * @param recordRead The body of the request.
     */
    @POST
    @Path("/v1/conversations/{rid}/reads")
    @Consumes({ "application/json" })
    @Produces({ "application/json" })
    void recordRead(
        @PathParam("rid") Integer rid,
        RecordRead recordRead
    );

    /**
     * Change a conversation: its name, its description, whether it is public, the workflow it is about.
     *
     * <p>{@code PATCH /v1/conversations/{rid}}, which asks {@code write} of the caller.
     *
     * @param rid The rid of the conversation.
     * @param updateConversation The body of the request.
     */
    @PATCH
    @Path("/v1/conversations/{rid}")
    @Consumes({ "application/json" })
    @Produces({ "application/json" })
    Conversation updateConversation(
        @PathParam("rid") Integer rid,
        UpdateConversation updateConversation
    );
}
