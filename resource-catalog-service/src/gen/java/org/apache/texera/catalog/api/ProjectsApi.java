// Generated from the Texera API contract (api/) by openapi-generator. Do not edit.
package org.apache.texera.catalog.api;

import org.apache.texera.catalog.model.CreateProject;
import org.apache.texera.catalog.model.Error;
import org.apache.texera.catalog.model.Resource;
import org.apache.texera.catalog.model.ResourcePage;
import jakarta.ws.rs.*;
import java.util.List;
import java.util.Map;

/**
 * The Projects routes of the Texera API, for a JAX-RS resource to implement.
 */
@Path("/")
public interface ProjectsApi {

    /**
     * Make a project, which the caller owns. A project is shared with named people only, never made public, and goes into no project.
     *
     * <p>{@code POST /v1/projects}, which asks {@code self} of the caller.
     *
     * @param createProject The body of the request.
     */
    @POST
    @Path("/v1/projects")
    @Consumes({ "application/json" })
    @Produces({ "application/json" })
    Resource createProject(
        CreateProject createProject
    );

    /**
     * List the projects the caller may read, newest first.
     *
     * <p>{@code GET /v1/projects}, which asks {@code list} of the caller.
     *
     * @param q Words to look for in the names and the descriptions.
     * @param shared True for only the projects others shared with the caller.
     * @param limit The most items to answer with.
     * @param cursor Where the page starts: the `nextCursor` of the page before it. Left out for the first page.
     */
    @GET
    @Path("/v1/projects")
    @Produces({ "application/json" })
    ResourcePage listProjects(
        @QueryParam("q") String q,
        @QueryParam("shared") Boolean shared,
        @QueryParam("limit") Integer limit,
        @QueryParam("cursor") String cursor
    );
}
