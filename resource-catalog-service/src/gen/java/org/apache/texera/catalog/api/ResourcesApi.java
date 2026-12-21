// Generated from the Texera API contract (api/) by openapi-generator. Do not edit.
package org.apache.texera.catalog.api;

import org.apache.texera.catalog.model.Error;
import org.apache.texera.catalog.model.KindPlural;
import org.apache.texera.catalog.model.MoveToProject;
import org.apache.texera.catalog.model.Resource;
import org.apache.texera.catalog.model.ResourceKind;
import org.apache.texera.catalog.model.ResourcePage;
import org.apache.texera.catalog.model.UpdateResource;
import org.apache.texera.catalog.model.Version;
import org.apache.texera.catalog.model.VersionPage;
import jakarta.ws.rs.*;
import java.util.List;
import java.util.Map;

/**
 * The Resources routes of the Texera API, for a JAX-RS resource to implement.
 */
@Path("/")
public interface ResourcesApi {

    /**
     * Delete a resource.
     *
     * <p>{@code DELETE /v1/{kind}/{rid}}, which asks {@code own} of the caller.
     *
     * @param kind The kind of resource, in the plural, as paths name it: `workflows` for a workflow, `computing-units` for a computing unit.
     * @param rid The rid of the resource.
     */
    @DELETE
    @Path("/v1/{kind}/{rid}")
    @Produces({ "application/json" })
    void deleteResource(
        @PathParam("kind") KindPlural kind,
        @PathParam("rid") Integer rid
    );

    /**
     * Read one resource of any kind, by its rid alone.
     *
     * <p>{@code GET /v1/resources/{rid}}, which asks {@code read} of the caller.
     * Agents have it as the MCP tool {@code get_resource}.
     *
     * @param rid The rid of the resource.
     * @param texeraConversation The rid of the conversation the request is made for, when it is made for one: a resource the request creates is recorded as made in that conversation, or in the session the conversation was started in, and one it reads as read by it.
     */
    @GET
    @Path("/v1/resources/{rid}")
    @Produces({ "application/json" })
    Resource getResource(
        @PathParam("rid") Integer rid,
        @HeaderParam("Texera-Conversation") Integer texeraConversation
    );

    /**
     * Read one resource under its kind. Not found when the rid is of another kind.
     *
     * <p>{@code GET /v1/{kind}/{rid}}, which asks {@code read} of the caller.
     *
     * @param kind The kind of resource, in the plural, as paths name it: `workflows` for a workflow, `computing-units` for a computing unit.
     * @param rid The rid of the resource.
     * @param texeraConversation The rid of the conversation the request is made for, when it is made for one: a resource the request creates is recorded as made in that conversation, or in the session the conversation was started in, and one it reads as read by it.
     */
    @GET
    @Path("/v1/{kind}/{rid}")
    @Produces({ "application/json" })
    Resource getResourceOfKind(
        @PathParam("kind") KindPlural kind,
        @PathParam("rid") Integer rid,
        @HeaderParam("Texera-Conversation") Integer texeraConversation
    );

    /**
     * Read one version of a resource.
     *
     * <p>{@code GET /v1/{kind}/{rid}/versions/{vno}}, which asks {@code read} of the caller.
     *
     * @param kind The kind of resource, in the plural, as paths name it: `workflows` for a workflow, `computing-units` for a computing unit.
     * @param rid The rid of the resource.
     * @param vno The number of the version.
     * @param texeraConversation The rid of the conversation the request is made for, when it is made for one: a resource the request creates is recorded as made in that conversation, or in the session the conversation was started in, and one it reads as read by it.
     */
    @GET
    @Path("/v1/{kind}/{rid}/versions/{vno}")
    @Produces({ "application/json" })
    Version getVersion(
        @PathParam("kind") KindPlural kind,
        @PathParam("rid") Integer rid,
        @PathParam("vno") Integer vno,
        @HeaderParam("Texera-Conversation") Integer texeraConversation
    );

    /**
     * List the resources of one kind that the caller may read.
     *
     * <p>{@code GET /v1/{kind}}, which asks {@code list} of the caller.
     *
     * @param kind The kind of resource, in the plural, as paths name it: `workflows` for a workflow, `computing-units` for a computing unit.
     * @param q Words to look for in the names and the descriptions.
     * @param shared True for only what others shared with the caller: what the caller may read and does not own.
     * @param createdIn Only what one conversation made: the rid of that conversation.
     * @param project Only what is in one project: the rid of that project.
     * @param limit The most items to answer with.
     * @param cursor Where the page starts: the `nextCursor` of the page before it. Left out for the first page.
     * @param texeraConversation The rid of the conversation the request is made for, when it is made for one: a resource the request creates is recorded as made in that conversation, or in the session the conversation was started in, and one it reads as read by it.
     */
    @GET
    @Path("/v1/{kind}")
    @Produces({ "application/json" })
    ResourcePage listResources(
        @PathParam("kind") KindPlural kind,
        @QueryParam("q") String q,
        @QueryParam("shared") Boolean shared,
        @QueryParam("createdIn") Integer createdIn,
        @QueryParam("project") Integer project,
        @QueryParam("limit") Integer limit,
        @QueryParam("cursor") String cursor,
        @HeaderParam("Texera-Conversation") Integer texeraConversation
    );

    /**
     * List the versions of a resource, newest first. A resource of a kind that keeps no versions has none.
     *
     * <p>{@code GET /v1/{kind}/{rid}/versions}, which asks {@code read} of the caller.
     * Agents have it as the MCP tool {@code list_versions}.
     *
     * @param kind The kind of resource, in the plural, as paths name it: `workflows` for a workflow, `computing-units` for a computing unit.
     * @param rid The rid of the resource.
     * @param texeraConversation The rid of the conversation the request is made for, when it is made for one: a resource the request creates is recorded as made in that conversation, or in the session the conversation was started in, and one it reads as read by it.
     */
    @GET
    @Path("/v1/{kind}/{rid}/versions")
    @Produces({ "application/json" })
    VersionPage listVersions(
        @PathParam("kind") KindPlural kind,
        @PathParam("rid") Integer rid,
        @HeaderParam("Texera-Conversation") Integer texeraConversation
    );

    /**
     * Put a resource into a project, out of the one it was in. Its owner's to do, who must be able to write in the project. A project goes into no project.
     *
     * <p>{@code PUT /v1/{kind}/{rid}/project}, which asks {@code own} of the caller.
     *
     * @param kind The kind of resource, in the plural, as paths name it: `workflows` for a workflow, `computing-units` for a computing unit.
     * @param rid The rid of the resource.
     * @param moveToProject The body of the request.
     */
    @PUT
    @Path("/v1/{kind}/{rid}/project")
    @Consumes({ "application/json" })
    @Produces({ "application/json" })
    Resource moveToProject(
        @PathParam("kind") KindPlural kind,
        @PathParam("rid") Integer rid,
        MoveToProject moveToProject
    );

    /**
     * Take a resource out of the project it is in, so it is in none. Its owner's to do.
     *
     * <p>{@code DELETE /v1/{kind}/{rid}/project}, which asks {@code own} of the caller.
     *
     * @param kind The kind of resource, in the plural, as paths name it: `workflows` for a workflow, `computing-units` for a computing unit.
     * @param rid The rid of the resource.
     */
    @DELETE
    @Path("/v1/{kind}/{rid}/project")
    @Produces({ "application/json" })
    Resource removeFromProject(
        @PathParam("kind") KindPlural kind,
        @PathParam("rid") Integer rid
    );

    /**
     * Search the resources the caller may read, across kinds.
     *
     * <p>{@code GET /v1/resources}, which asks {@code list} of the caller.
     * Agents have it as the MCP tool {@code search_resources}.
     *
     * @param kind Only resources of one kind.
     * @param q Words to look for in the names and the descriptions.
     * @param shared True for only what others shared with the caller: what the caller may read and does not own.
     * @param createdIn Only what one conversation made: the rid of that conversation.
     * @param project Only what is in one project: the rid of that project.
     * @param limit The most items to answer with.
     * @param cursor Where the page starts: the `nextCursor` of the page before it. Left out for the first page.
     * @param texeraConversation The rid of the conversation the request is made for, when it is made for one: a resource the request creates is recorded as made in that conversation, or in the session the conversation was started in, and one it reads as read by it.
     */
    @GET
    @Path("/v1/resources")
    @Produces({ "application/json" })
    ResourcePage searchResources(
        @QueryParam("kind") ResourceKind kind,
        @QueryParam("q") String q,
        @QueryParam("shared") Boolean shared,
        @QueryParam("createdIn") Integer createdIn,
        @QueryParam("project") Integer project,
        @QueryParam("limit") Integer limit,
        @QueryParam("cursor") String cursor,
        @HeaderParam("Texera-Conversation") Integer texeraConversation
    );

    /**
     * Change what every kind has in common: the name, the description, whether it is public.
     *
     * <p>{@code PATCH /v1/{kind}/{rid}}, which asks {@code write} of the caller.
     *
     * @param kind The kind of resource, in the plural, as paths name it: `workflows` for a workflow, `computing-units` for a computing unit.
     * @param rid The rid of the resource.
     * @param updateResource The body of the request.
     */
    @PATCH
    @Path("/v1/{kind}/{rid}")
    @Consumes({ "application/json" })
    @Produces({ "application/json" })
    Resource updateResource(
        @PathParam("kind") KindPlural kind,
        @PathParam("rid") Integer rid,
        UpdateResource updateResource
    );
}
