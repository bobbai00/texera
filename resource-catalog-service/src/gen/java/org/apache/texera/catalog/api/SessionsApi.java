// Generated from the Texera API contract (api/) by openapi-generator. Do not edit.
package org.apache.texera.catalog.api;

import org.apache.texera.catalog.model.CreateSession;
import org.apache.texera.catalog.model.Error;
import org.apache.texera.catalog.model.Resource;
import org.apache.texera.catalog.model.ResourcePage;
import jakarta.ws.rs.*;
import java.util.List;
import java.util.Map;

/**
 * The Sessions routes of the Texera API, for a JAX-RS resource to implement.
 */
@Path("/")
public interface SessionsApi {

    /**
     * Make a session, which the caller owns, with an empty draft. It is private to the caller until they share it.
     *
     * <p>{@code POST /v1/sessions}, which asks {@code self} of the caller.
     *
     * @param createSession The body of the request.
     * @param texeraProject The rid of the project a resource the request creates goes into, which the caller must be able to write in. Left out, it goes into the project of the conversation the request is made for, if that is in one, and otherwise into none.
     */
    @POST
    @Path("/v1/sessions")
    @Consumes({ "application/json" })
    @Produces({ "application/json" })
    Resource createSession(
        CreateSession createSession,
        @HeaderParam("Texera-Project") Integer texeraProject
    );

    /**
     * List the sessions the caller may read, newest first.
     *
     * <p>{@code GET /v1/sessions}, which asks {@code list} of the caller.
     *
     * @param q Words to look for in the names and the descriptions.
     * @param shared True for only the sessions others shared with the caller.
     * @param project Only the sessions in one project: the rid of that project.
     * @param limit The most items to answer with.
     * @param cursor Where the page starts: the `nextCursor` of the page before it. Left out for the first page.
     */
    @GET
    @Path("/v1/sessions")
    @Produces({ "application/json" })
    ResourcePage listSessions(
        @QueryParam("q") String q,
        @QueryParam("shared") Boolean shared,
        @QueryParam("project") Integer project,
        @QueryParam("limit") Integer limit,
        @QueryParam("cursor") String cursor
    );
}
