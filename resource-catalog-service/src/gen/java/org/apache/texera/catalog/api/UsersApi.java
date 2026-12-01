// Generated from the Texera API contract (api/) by openapi-generator. Do not edit.
package org.apache.texera.catalog.api;

import org.apache.texera.catalog.model.Error;
import org.apache.texera.catalog.model.UserRef;
import jakarta.ws.rs.*;
import java.util.List;
import java.util.Map;

/**
 * The Users routes of the Texera API, for a JAX-RS resource to implement.
 */
@Path("/")
public interface UsersApi {

    /**
     * Find the user who has an email address. Not found when no user has it.
     *
     * <p>{@code GET /v1/users}, which asks {@code self} of the caller.
     * Agents have it as the MCP tool {@code find_user}.
     *
     * @param email The user's email address, in full.
     */
    @GET
    @Path("/v1/users")
    @Produces({ "application/json" })
    UserRef findUser(
        @QueryParam("email") String email
    );

    /**
     * Read who the caller is.
     *
     * <p>{@code GET /v1/users/me}, which asks {@code self} of the caller.
     *
     */
    @GET
    @Path("/v1/users/me")
    @Produces({ "application/json" })
    UserRef getCurrentUser();
}
