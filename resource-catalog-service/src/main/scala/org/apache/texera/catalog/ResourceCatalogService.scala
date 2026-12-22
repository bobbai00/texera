/*
 * Licensed to the Apache Software Foundation (ASF) under one
 * or more contributor license agreements.  See the NOTICE file
 * distributed with this work for additional information
 * regarding copyright ownership.  The ASF licenses this file
 * to you under the Apache License, Version 2.0 (the
 * "License"); you may not use this file except in compliance
 * with the License.  You may obtain a copy of the License at
 *
 *   http://www.apache.org/licenses/LICENSE-2.0
 *
 * Unless required by applicable law or agreed to in writing,
 * software distributed under the License is distributed on an
 * "AS IS" BASIS, WITHOUT WARRANTIES OR CONDITIONS OF ANY
 * KIND, either express or implied.  See the License for the
 * specific language governing permissions and limitations
 * under the License.
 */

package org.apache.texera.catalog

import com.fasterxml.jackson.annotation.JsonInclude
import com.fasterxml.jackson.databind.SerializationFeature
import com.typesafe.scalalogging.LazyLogging
import io.dropwizard.configuration.{EnvironmentVariableSubstitutor, SubstitutingSourceProvider}
import io.dropwizard.core.setup.{Bootstrap, Environment}
import io.dropwizard.core.{Application, Configuration}
import org.apache.texera.auth.{AuthFeatures, RequestLoggingFilter}
import org.apache.texera.catalog.resource.{
  AccessResource,
  ConversationsResource,
  EnvironmentsResource,
  ErrorMapper,
  ExecutionsResource,
  ExternalResourcesResource,
  ProjectsResource,
  LineagesResource,
  OperatorExecutionsResource,
  PermissionFilter,
  ResourcesResource,
  UsersResource
}
import org.apache.texera.catalog.model.ExecutionResult
import org.apache.texera.common.config.StorageConfig
import org.apache.texera.dao.SqlServer
import org.apache.texera.resource.Environments
import org.apache.texera.service.resource.HealthCheckResource

import java.nio.file.Path

class ResourceCatalogServiceConfiguration extends Configuration {}

/**
  * The Resource Catalog Service: answers the unified resource API (the contract in `api/`) for
  * every kind of resource: lists and search, a resource's shared fields, its versions, its
  * access list, its lineage, the access check, conversations with their messages, external
  * resources with their files, and environments with their versions. A workflow's executions
  * come in here too: the caller is checked here, and the work is handed to the shared editing
  * service, which holds the workflow as it is being edited. What else is specific to another
  * kind stays with the kind's own service.
  */
class ResourceCatalogService
    extends Application[ResourceCatalogServiceConfiguration]
    with LazyLogging {

  override def initialize(bootstrap: Bootstrap[ResourceCatalogServiceConfiguration]): Unit = {
    bootstrap.setConfigurationSourceProvider(
      new SubstitutingSourceProvider(
        bootstrap.getConfigurationSourceProvider,
        new EnvironmentVariableSubstitutor(false)
      )
    )
    bootstrap.getObjectMapper.registerModule(OrderedScalaModule)
    // The contract's date-times are strings, and a field that is absent is left out.
    bootstrap.getObjectMapper.disable(SerializationFeature.WRITE_DATES_AS_TIMESTAMPS)
    bootstrap.getObjectMapper.setSerializationInclusion(JsonInclude.Include.NON_ABSENT)
    bootstrap.getObjectMapper
      .addMixIn(classOf[ExecutionResult], classOf[ExecutionsResource.KeepsEmptyCells])

    SqlServer.initConnection(
      StorageConfig.jdbcUrl,
      StorageConfig.jdbcUsername,
      StorageConfig.jdbcPassword,
      applicationName = "texera-resource-catalog-service"
    )
  }

  override def run(
      configuration: ResourceCatalogServiceConfiguration,
      environment: Environment
  ): Unit = {
    org.apache.texera.observability.OtelInit.init("resource-catalog-service")

    // The contract's routes start at /v1, so the public paths are /api/v1/...
    environment.jersey.setUrlPattern("/api/*")
    environment.jersey.register(classOf[HealthCheckResource])
    AuthFeatures.register(environment)
    environment.jersey.register(classOf[ErrorMapper])
    environment.jersey.register(classOf[PermissionFilter])

    // A handler is made for each request, with the request's caller.
    environment.jersey.register(classOf[ResourcesResource])
    environment.jersey.register(classOf[AccessResource])
    environment.jersey.register(classOf[UsersResource])
    environment.jersey.register(classOf[ConversationsResource])
    environment.jersey.register(classOf[ExternalResourcesResource])
    environment.jersey.register(classOf[ProjectsResource])
    environment.jersey.register(classOf[EnvironmentsResource])
    environment.jersey.register(classOf[LineagesResource])
    environment.jersey.register(classOf[OperatorExecutionsResource])
    environment.jersey.register(classOf[ExecutionsResource])

    // The environments that come with Texera, as this release lists them, and the builds of
    // them this release runs.
    val synced = Environments.syncBuiltins(SqlServer.getInstance().createDSLContext())
    logger.info(
      s"Built-in environments: made or given a version: ${synced.changed.mkString(", ")}; " +
        s"left out: ${synced.skipped.mkString(", ")}."
    )

    RequestLoggingFilter.register(environment.getApplicationContext)
  }
}

object ResourceCatalogService {
  def main(args: Array[String]): Unit = {
    val configFilePath = Path
      .of(sys.env.getOrElse("TEXERA_HOME", "."))
      .resolve("resource-catalog-service")
      .resolve("src")
      .resolve("main")
      .resolve("resources")
      .resolve("resource-catalog-service-web-config.yaml")
      .toAbsolutePath
      .toString
    new ResourceCatalogService().run("server", configFilePath)
  }
}
