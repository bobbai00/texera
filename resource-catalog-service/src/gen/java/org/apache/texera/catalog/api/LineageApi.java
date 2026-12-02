// Generated from the Texera API contract (api/) by openapi-generator. Do not edit.
package org.apache.texera.catalog.api;

import org.apache.texera.catalog.model.Error;
import org.apache.texera.catalog.model.Lineage;
import jakarta.ws.rs.*;
import java.util.List;
import java.util.Map;

/**
 * The Lineage routes of the Texera API, for a JAX-RS resource to implement.
 */
@Path("/")
public interface LineageApi {

    /**
     * The lineage of a resource. For a workflow: its executed versions and its newest, what each reads and was made from, their executions and results. For a dataset, a model or a repository, only what came of it: the workflow versions that read it or were made from it, their executions, and the results of the operators that use it and of those after them.
     *
     * <p>{@code GET /v1/resources/{rid}/lineage}, which asks {@code read} of the caller.
     *
     * @param rid The rid of the resource.
     */
    @GET
    @Path("/v1/resources/{rid}/lineage")
    @Produces({ "application/json" })
    Lineage getLineage(
        @PathParam("rid") Integer rid
    );
}
