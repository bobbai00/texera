// Generated from the Texera API contract (api/) by openapi-generator. Do not edit.
package org.apache.texera.catalog.api;

import org.apache.texera.catalog.model.AddExternalResource;
import org.apache.texera.catalog.model.Error;
import org.apache.texera.catalog.model.ExternalFileContent;
import org.apache.texera.catalog.model.ExternalFileList;
import org.apache.texera.catalog.model.ExternalResource;
import org.apache.texera.catalog.model.ExternalResourcePage;
import org.apache.texera.catalog.model.UpdateResource;
import jakarta.ws.rs.*;
import java.util.List;
import java.util.Map;

/**
 * The ExternalResources routes of the Texera API, for a JAX-RS resource to implement.
 */
@Path("/")
public interface ExternalResourcesApi {

    /**
     * Add an external resource, which the caller owns, by its address, pinned at the revision it is at now. Adding one the caller already added gives that one back as it is.
     *
     * <p>{@code POST /v1/external-resources}, which asks {@code self} of the caller.
     * Agents have it as the MCP tool {@code add_external_resource}.
     *
     * @param addExternalResource The body of the request.
     * @param texeraConversation The rid of the conversation the request is made for, when it is made for one: a resource the request creates is recorded as made in that conversation, or in the session the conversation was started in, and one it reads as read by it.
     * @param texeraProject The rid of the project a resource the request creates goes into, which the caller must be able to write in. Left out, it goes into the project of the conversation the request is made for, if that is in one, and otherwise into none.
     */
    @POST
    @Path("/v1/external-resources")
    @Consumes({ "application/json" })
    @Produces({ "application/json" })
    ExternalResource addExternalResource(
        AddExternalResource addExternalResource,
        @HeaderParam("Texera-Conversation") Integer texeraConversation,
        @HeaderParam("Texera-Project") Integer texeraProject
    );

    /**
     * Delete an external resource: what Texera keeps of it. The resource itself stays where it is kept.
     *
     * <p>{@code DELETE /v1/external-resources/{rid}}, which asks {@code own} of the caller.
     *
     * @param rid The rid of the external resource.
     */
    @DELETE
    @Path("/v1/external-resources/{rid}")
    @Produces({ "application/json" })
    void deleteExternalResource(
        @PathParam("rid") Integer rid
    );

    /**
     * Read one external resource.
     *
     * <p>{@code GET /v1/external-resources/{rid}}, which asks {@code read} of the caller.
     *
     * @param rid The rid of the external resource.
     * @param texeraConversation The rid of the conversation the request is made for, when it is made for one: a resource the request creates is recorded as made in that conversation, or in the session the conversation was started in, and one it reads as read by it.
     */
    @GET
    @Path("/v1/external-resources/{rid}")
    @Produces({ "application/json" })
    ExternalResource getExternalResource(
        @PathParam("rid") Integer rid,
        @HeaderParam("Texera-Conversation") Integer texeraConversation
    );

    /**
     * List the files of an external resource at its revision.
     *
     * <p>{@code GET /v1/external-resources/{rid}/files}, which asks {@code read} of the caller.
     * Agents have it as the MCP tool {@code list_external_resource_files}.
     *
     * @param rid The rid of the external resource.
     * @param prefix Only the files under this folder, such as `src/`.
     * @param texeraConversation The rid of the conversation the request is made for, when it is made for one: a resource the request creates is recorded as made in that conversation, or in the session the conversation was started in, and one it reads as read by it.
     */
    @GET
    @Path("/v1/external-resources/{rid}/files")
    @Produces({ "application/json" })
    ExternalFileList listExternalResourceFiles(
        @PathParam("rid") Integer rid,
        @QueryParam("prefix") String prefix,
        @HeaderParam("Texera-Conversation") Integer texeraConversation
    );

    /**
     * List the external resources the caller may read.
     *
     * <p>{@code GET /v1/external-resources}, which asks {@code list} of the caller.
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
    @Path("/v1/external-resources")
    @Produces({ "application/json" })
    ExternalResourcePage listExternalResources(
        @QueryParam("q") String q,
        @QueryParam("shared") Boolean shared,
        @QueryParam("createdIn") Integer createdIn,
        @QueryParam("project") Integer project,
        @QueryParam("limit") Integer limit,
        @QueryParam("cursor") String cursor,
        @HeaderParam("Texera-Conversation") Integer texeraConversation
    );

    /**
     * Read one file of an external resource at its revision.
     *
     * <p>{@code GET /v1/external-resources/{rid}/file}, which asks {@code read} of the caller.
     * Agents have it as the MCP tool {@code read_external_resource_file}.
     *
     * @param rid The rid of the external resource.
     * @param path The file's path from the resource's root, such as `src/analysis.py`.
     * @param texeraConversation The rid of the conversation the request is made for, when it is made for one: a resource the request creates is recorded as made in that conversation, or in the session the conversation was started in, and one it reads as read by it.
     */
    @GET
    @Path("/v1/external-resources/{rid}/file")
    @Produces({ "application/json" })
    ExternalFileContent readExternalResourceFile(
        @PathParam("rid") Integer rid,
        @QueryParam("path") String path,
        @HeaderParam("Texera-Conversation") Integer texeraConversation
    );

    /**
     * Change what every kind has in common: the name, the description, whether it is public.
     *
     * <p>{@code PATCH /v1/external-resources/{rid}}, which asks {@code write} of the caller.
     *
     * @param rid The rid of the external resource.
     * @param updateResource The body of the request.
     */
    @PATCH
    @Path("/v1/external-resources/{rid}")
    @Consumes({ "application/json" })
    @Produces({ "application/json" })
    ExternalResource updateExternalResource(
        @PathParam("rid") Integer rid,
        UpdateResource updateResource
    );
}
