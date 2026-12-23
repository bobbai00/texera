// Generated from the Texera API contract (api/) by openapi-generator. Do not edit.
package org.apache.texera.catalog.api;

import org.apache.texera.catalog.model.Error;
import org.apache.texera.catalog.model.OperatorTypeList;
import org.apache.texera.catalog.model.OperatorTypeSchemaList;
import jakarta.ws.rs.*;
import java.util.List;
import java.util.Map;

/**
 * The OperatorTypes routes of the Texera API, for a JAX-RS resource to implement.
 */
@Path("/")
public interface OperatorTypesApi {

    /**
     * Read the settings and the ports of operator types.
     *
     * <p>{@code GET /v1/operator-schemas}, which asks {@code list} of the caller.
     * Agents have it as the MCP tool {@code get_operator_schemas}.
     *
     * @param operatorTypes The operator types, as list_operator_types names them, such as Aggregate. At most 20.
     */
    @GET
    @Path("/v1/operator-schemas")
    @Produces({ "application/json" })
    OperatorTypeSchemaList getOperatorSchemas(
        @QueryParam("operatorTypes") List<String> operatorTypes
    );

    /**
     * List every operator type with what it does.
     *
     * <p>{@code GET /v1/operator-types}, which asks {@code list} of the caller.
     * Agents have it as the MCP tool {@code list_operator_types}.
     *
     */
    @GET
    @Path("/v1/operator-types")
    @Produces({ "application/json" })
    OperatorTypeList listOperatorTypes();
}
