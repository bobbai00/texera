// Generated from the Texera API contract (api/) by openapi-generator. Do not edit.
package org.apache.texera.catalog.api;

import org.apache.texera.catalog.model.AccessCheck;
import org.apache.texera.catalog.model.AccessDecision;
import org.apache.texera.catalog.model.AccessEntry;
import org.apache.texera.catalog.model.AccessList;
import org.apache.texera.catalog.model.Error;
import org.apache.texera.catalog.model.GrantAccess;
import org.apache.texera.catalog.model.KindPlural;
import jakarta.ws.rs.*;
import java.util.List;
import java.util.Map;

/**
 * The Access routes of the Texera API, for a JAX-RS resource to implement.
 */
@Path("/")
public interface AccessApi {

    /**
     * Check the caller's access to one resource, for a service that must decide before it serves them.
     *
     * <p>{@code POST /v1/access/evaluation}, which asks {@code self} of the caller.
     *
     * @param accessCheck The body of the request.
     */
    @POST
    @Path("/v1/access/evaluation")
    @Consumes({ "application/json" })
    @Produces({ "application/json" })
    AccessDecision evaluateAccess(
        AccessCheck accessCheck
    );

    /**
     * Share a resource with a user, or change what they were given.
     *
     * <p>{@code PUT /v1/{kind}/{rid}/access/{uid}}, which asks {@code write} of the caller.
     * Agents have it as the MCP tool {@code share_resource}.
     *
     * @param kind The kind of resource, in the plural, as paths name it: `workflows` for a workflow, `computing-units` for a computing unit.
     * @param rid The rid of the resource.
     * @param uid The uid of the user. `find_user` finds it from an email address.
     * @param grantAccess The body of the request.
     */
    @PUT
    @Path("/v1/{kind}/{rid}/access/{uid}")
    @Consumes({ "application/json" })
    @Produces({ "application/json" })
    AccessEntry grantAccess(
        @PathParam("kind") KindPlural kind,
        @PathParam("rid") Integer rid,
        @PathParam("uid") Integer uid,
        GrantAccess grantAccess
    );

    /**
     * Read who a resource is shared with.
     *
     * <p>{@code GET /v1/{kind}/{rid}/access}, which asks {@code read} of the caller.
     * Agents have it as the MCP tool {@code list_access}.
     *
     * @param kind The kind of resource, in the plural, as paths name it: `workflows` for a workflow, `computing-units` for a computing unit.
     * @param rid The rid of the resource.
     */
    @GET
    @Path("/v1/{kind}/{rid}/access")
    @Produces({ "application/json" })
    AccessList listAccess(
        @PathParam("kind") KindPlural kind,
        @PathParam("rid") Integer rid
    );

    /**
     * Stop sharing a resource with a user. Write to take back someone else's access; read is enough to give up your own.
     *
     * <p>{@code DELETE /v1/{kind}/{rid}/access/{uid}}, which asks {@code read} of the caller.
     * Agents have it as the MCP tool {@code unshare_resource}.
     *
     * @param kind The kind of resource, in the plural, as paths name it: `workflows` for a workflow, `computing-units` for a computing unit.
     * @param rid The rid of the resource.
     * @param uid The uid of the user. `find_user` finds it from an email address.
     */
    @DELETE
    @Path("/v1/{kind}/{rid}/access/{uid}")
    @Produces({ "application/json" })
    void revokeAccess(
        @PathParam("kind") KindPlural kind,
        @PathParam("rid") Integer rid,
        @PathParam("uid") Integer uid
    );
}
