// Generated from the Texera API contract (api/) by openapi-generator. Do not edit.
package org.apache.texera.catalog.api;

import org.apache.texera.catalog.model.CreateEnvironment;
import org.apache.texera.catalog.model.CreateEnvironmentVersion;
import org.apache.texera.catalog.model.Environment;
import org.apache.texera.catalog.model.EnvironmentPage;
import org.apache.texera.catalog.model.EnvironmentVersion;
import org.apache.texera.catalog.model.EnvironmentVersionPage;
import org.apache.texera.catalog.model.Error;
import org.apache.texera.catalog.model.MoveToProject;
import org.apache.texera.catalog.model.UpdateResource;
import jakarta.ws.rs.*;
import java.util.List;
import java.util.Map;

/**
 * The Environments routes of the Texera API, for a JAX-RS resource to implement.
 */
@Path("/")
public interface EnvironmentsApi {

    /**
     * Make a resource of this kind, which the caller owns.
     *
     * <p>{@code POST /v1/environments}, which asks {@code self} of the caller.
     * Agents have it as the MCP tool {@code create_environment}.
     *
     * @param createEnvironment The body of the request.
     * @param texeraProject The rid of the project a resource the request creates goes into, which the caller must be able to write in. Left out, it goes into the project of the conversation the request is made for, if that is in one, and otherwise into none.
     * @param texeraConversation The rid of the conversation the request is made for, when it is made for one: a resource the request creates is recorded as made in that conversation, or in the session the conversation was started in, and one it reads as read by it.
     */
    @POST
    @Path("/v1/environments")
    @Consumes({ "application/json" })
    @Produces({ "application/json" })
    Environment createEnvironment(
        CreateEnvironment createEnvironment,
        @HeaderParam("Texera-Project") Integer texeraProject,
        @HeaderParam("Texera-Conversation") Integer texeraConversation
    );

    /**
     * Make a new version of a resource, numbered one more than its newest.
     *
     * <p>{@code POST /v1/environments/{rid}/versions}, which asks {@code write} of the caller.
     *
     * @param rid The rid of the resource.
     * @param createEnvironmentVersion The body of the request.
     */
    @POST
    @Path("/v1/environments/{rid}/versions")
    @Consumes({ "application/json" })
    @Produces({ "application/json" })
    EnvironmentVersion createEnvironmentVersion(
        @PathParam("rid") Integer rid,
        CreateEnvironmentVersion createEnvironmentVersion
    );

    /**
     * Delete a resource of this kind.
     *
     * <p>{@code DELETE /v1/environments/{rid}}, which asks {@code own} of the caller.
     *
     * @param rid The rid of the resource.
     */
    @DELETE
    @Path("/v1/environments/{rid}")
    @Produces({ "application/json" })
    void deleteEnvironment(
        @PathParam("rid") Integer rid
    );

    /**
     * Read one resource of this kind. Not found when the rid is of another kind.
     *
     * <p>{@code GET /v1/environments/{rid}}, which asks {@code read} of the caller.
     *
     * @param rid The rid of the resource.
     * @param texeraConversation The rid of the conversation the request is made for, when it is made for one: a resource the request creates is recorded as made in that conversation, or in the session the conversation was started in, and one it reads as read by it.
     */
    @GET
    @Path("/v1/environments/{rid}")
    @Produces({ "application/json" })
    Environment getEnvironment(
        @PathParam("rid") Integer rid,
        @HeaderParam("Texera-Conversation") Integer texeraConversation
    );

    /**
     * Read one version of a resource.
     *
     * <p>{@code GET /v1/environments/{rid}/versions/{vno}}, which asks {@code read} of the caller.
     * Agents have it as the MCP tool {@code get_environment_version}.
     *
     * @param rid The rid of the resource.
     * @param vno The number of the version.
     * @param texeraConversation The rid of the conversation the request is made for, when it is made for one: a resource the request creates is recorded as made in that conversation, or in the session the conversation was started in, and one it reads as read by it.
     */
    @GET
    @Path("/v1/environments/{rid}/versions/{vno}")
    @Produces({ "application/json" })
    EnvironmentVersion getEnvironmentVersion(
        @PathParam("rid") Integer rid,
        @PathParam("vno") Integer vno,
        @HeaderParam("Texera-Conversation") Integer texeraConversation
    );

    /**
     * List the versions of a resource, newest first.
     *
     * <p>{@code GET /v1/environments/{rid}/versions}, which asks {@code read} of the caller.
     *
     * @param rid The rid of the resource.
     * @param texeraConversation The rid of the conversation the request is made for, when it is made for one: a resource the request creates is recorded as made in that conversation, or in the session the conversation was started in, and one it reads as read by it.
     */
    @GET
    @Path("/v1/environments/{rid}/versions")
    @Produces({ "application/json" })
    EnvironmentVersionPage listEnvironmentVersions(
        @PathParam("rid") Integer rid,
        @HeaderParam("Texera-Conversation") Integer texeraConversation
    );

    /**
     * List the resources of this kind that the caller may read, newest first.
     *
     * <p>{@code GET /v1/environments}, which asks {@code list} of the caller.
     * Agents have it as the MCP tool {@code list_environments}.
     *
     * @param q Words to look for in the names and the descriptions.
     * @param shared True for only what others shared with the caller: what the caller may read and does not own.
     * @param createdIn Only what one conversation made: the rid of that conversation.
     * @param project Only what is in one project: the rid of that project.
     * @param limit The most items to answer with.
     * @param cursor Where the page starts: the `nextCursor` of the page before it. Left out for the first page.
     * @param texeraConversation The rid of the conversation the request is made for, when it is made for one: a resource the request creates is recorded as made in that conversation, or in the session the conversation was started in, and one it reads as read by it.
     */
    @GET
    @Path("/v1/environments")
    @Produces({ "application/json" })
    EnvironmentPage listEnvironments(
        @QueryParam("q") String q,
        @QueryParam("shared") Boolean shared,
        @QueryParam("createdIn") Integer createdIn,
        @QueryParam("project") Integer project,
        @QueryParam("limit") Integer limit,
        @QueryParam("cursor") String cursor,
        @HeaderParam("Texera-Conversation") Integer texeraConversation
    );

    /**
     * Put a resource into a project, out of the one it was in. Its owner's to do, who must be able to write in the project.
     *
     * <p>{@code PUT /v1/environments/{rid}/project}, which asks {@code own} of the caller.
     *
     * @param rid The rid of the resource.
     * @param moveToProject The body of the request.
     */
    @PUT
    @Path("/v1/environments/{rid}/project")
    @Consumes({ "application/json" })
    @Produces({ "application/json" })
    Environment moveEnvironmentToProject(
        @PathParam("rid") Integer rid,
        MoveToProject moveToProject
    );

    /**
     * Take a resource out of the project it is in, so it is in none. Its owner's to do.
     *
     * <p>{@code DELETE /v1/environments/{rid}/project}, which asks {@code own} of the caller.
     *
     * @param rid The rid of the resource.
     */
    @DELETE
    @Path("/v1/environments/{rid}/project")
    @Produces({ "application/json" })
    Environment removeEnvironmentFromProject(
        @PathParam("rid") Integer rid
    );

    /**
     * Change what every kind has in common: the name, the description, whether it is public.
     *
     * <p>{@code PATCH /v1/environments/{rid}}, which asks {@code write} of the caller.
     *
     * @param rid The rid of the resource.
     * @param updateResource The body of the request.
     */
    @PATCH
    @Path("/v1/environments/{rid}")
    @Consumes({ "application/json" })
    @Produces({ "application/json" })
    Environment updateEnvironment(
        @PathParam("rid") Integer rid,
        UpdateResource updateResource
    );
}
