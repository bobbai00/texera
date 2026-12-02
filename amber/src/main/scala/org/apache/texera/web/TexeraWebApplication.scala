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

package org.apache.texera.web

import com.github.dirkraft.dropwizard.fileassets.FileAssetsBundle
import com.typesafe.scalalogging.LazyLogging
import io.dropwizard.auth.AuthValueFactoryProvider
import io.dropwizard.configuration.{EnvironmentVariableSubstitutor, SubstitutingSourceProvider}
import io.dropwizard.lifecycle.Managed
import io.dropwizard.setup.{Bootstrap, Environment}
import io.dropwizard.websockets.WebsocketBundle
import org.apache.texera.common.config.StorageConfig
import org.apache.texera.amber.core.storage.CatalogIdentity
import org.apache.texera.amber.engine.common.Utils
import org.apache.texera.amber.util.{JSONUtils, ObjectMapperUtils}
import org.apache.texera.auth.SessionUser
import org.apache.texera.dao.SqlServer
import org.apache.texera.resource.WorkflowLineage
import org.apache.texera.web.auth.JwtAuth.setupJwtAuth
import org.apache.texera.web.resource._
import org.apache.texera.web.resource.auth.{
  AppleAuthResource,
  AuthResource,
  GoogleAuthResource,
  OrcidAuthResource
}
import org.apache.texera.web.resource.dashboard.DashboardResource
import org.apache.texera.web.resource.dashboard.admin.execution.AdminExecutionResource
import org.apache.texera.web.resource.dashboard.admin.user.AdminUserResource
import org.apache.texera.web.resource.dashboard.hub.HubResource
import org.apache.texera.web.resource.dashboard.user.UserResource
import org.apache.texera.web.resource.dashboard.user.environment.EnvironmentResource
import org.apache.texera.web.resource.dashboard.user.warehouse.WarehouseResource
import org.apache.texera.web.resource.dashboard.user.quota.UserQuotaResource
import org.apache.texera.web.resource.dashboard.user.workflow.{
  ExecutionResource,
  WorkflowAccessResource,
  WorkflowExecutionsResource,
  WorkflowResource,
  WorkflowVersionResource
}
import org.apache.texera.web.service.CatalogSetup
import org.apache.texera.web.service.execution.ExecutionClosingJob
import org.eclipse.jetty.server.session.SessionHandler
import org.eclipse.jetty.servlet.{ErrorPageErrorHandler, FilterHolder}
import org.eclipse.jetty.websocket.server.WebSocketUpgradeFilter
import org.glassfish.jersey.server.filter.RolesAllowedDynamicFeature

import java.time.Duration
import scala.util.control.NonFatal

object TexeraWebApplication {

  def main(args: Array[String]): Unit = {

    // TODO: figure out a safety way of calling discardUncommittedChangesOfAllDatasets
    // Currently in kubernetes, multiple pods calling this function can result into thread competition
    // discardUncommittedChangesOfAllDatasets()

    // start web server
    new TexeraWebApplication().run(
      "server",
      Utils.amberHomePath
        .resolve("src")
        .resolve("main")
        .resolve("resources")
        .resolve("web-config.yml")
        .toString
    )
  }
}

class TexeraWebApplication
    extends io.dropwizard.Application[TexeraWebConfiguration]
    with LazyLogging {

  override def initialize(bootstrap: Bootstrap[TexeraWebConfiguration]): Unit = {
    // enable environment variable substitution in YAML config
    bootstrap.setConfigurationSourceProvider(
      new SubstitutingSourceProvider(
        bootstrap.getConfigurationSourceProvider,
        new EnvironmentVariableSubstitutor(false)
      )
    )
    // serve static frontend GUI files
    bootstrap.addBundle(new FileAssetsBundle("../../frontend/dist", "/", "index.html"))
    // add websocket bundle
    bootstrap.addBundle(new WebsocketBundle(classOf[CollaborationResource]))
    // register the Scala module and the loop-variable module on dropwizard's default object
    // mapper: creating an execution reads a workflow's logical plan, `$K` placeholders included
    JSONUtils.registerWorkflowModules(bootstrap.getObjectMapper)
  }

  override def run(configuration: TexeraWebConfiguration, environment: Environment): Unit = {
    // Every request of this service to the catalog carries the platform's token.
    CatalogIdentity.use(CatalogIdentity.Platform)
    // The catalog is made ready once the server starts, off its start: the service answers
    // meanwhile, and a create waits for it.
    environment
      .lifecycle()
      .manage(new Managed {
        override def start(): Unit = CatalogSetup.forDeployment.ensureInBackground()
        override def stop(): Unit = ()
      })
    org.apache.texera.observability.OtelInit.init("texera-web-application")
    ObjectMapperUtils.warmupObjectMapperForOperatorsSerde()

    // serve backend at /api
    environment.jersey.setUrlPattern("/api/*")

    SqlServer.initConnection(
      StorageConfig.jdbcUrl,
      StorageConfig.jdbcUsername,
      StorageConfig.jdbcPassword,
      applicationName = "texera-dashboard"
    )

    // redirect all 404 to index page, according to Angular routing requirements
    val eph = new ErrorPageErrorHandler
    eph.addErrorPage(404, "/")
    environment.getApplicationContext.setErrorHandler(eph)

    val webSocketUpgradeFilter =
      WebSocketUpgradeFilter.configureContext(environment.getApplicationContext)
    webSocketUpgradeFilter.getFactory.getPolicy.setIdleTimeout(Duration.ofHours(1).toMillis)
    environment.getApplicationContext.setAttribute(
      classOf[WebSocketUpgradeFilter].getName,
      webSocketUpgradeFilter
    )

    // register SessionHandler
    environment.jersey.register(classOf[SessionHandler])
    environment.servlets.setSessionHandler(new SessionHandler)

    environment.jersey.register(classOf[SystemMetadataResource])

    environment.jersey.register(classOf[HealthCheckResource])

    setupJwtAuth(environment)

    environment.jersey.register(
      new AuthValueFactoryProvider.Binder[SessionUser](classOf[SessionUser])
    )
    environment.jersey.register(classOf[RolesAllowedDynamicFeature])

    environment.jersey.register(classOf[AuthResource])
    environment.jersey.register(classOf[GoogleAuthResource])
    environment.jersey.register(classOf[OrcidAuthResource])
    environment.jersey.register(classOf[AppleAuthResource])
    environment.jersey.register(classOf[UserConfigResource])
    environment.jersey.register(classOf[FeedbackResource])
    environment.jersey.register(classOf[AdminUserResource])
    environment.jersey.register(classOf[WorkflowAccessResource])
    environment.jersey.register(classOf[WorkflowResource])
    environment.jersey.register(classOf[HubResource])
    environment.jersey.register(classOf[UserResource])
    environment.jersey.register(classOf[WorkflowVersionResource])
    environment.jersey.register(classOf[WorkflowExecutionsResource])
    // Shares /executions with WorkflowExecutionsResource; only the Dashboard creates executions.
    environment.jersey.register(classOf[ExecutionResource])
    environment.jersey.register(classOf[DashboardResource])
    environment.jersey.register(classOf[GmailResource])
    environment.jersey.register(classOf[AdminExecutionResource])
    environment.jersey.register(classOf[UserQuotaResource])
    environment.jersey.register(classOf[AIAssistantResource])
    environment.jersey.register(classOf[HuggingFaceModelResource])
    environment.jersey.register(classOf[WarehouseResource])
    environment.jersey.register(classOf[EnvironmentResource])

    // Records how each execution ended, from its log in the lake: no computing unit writes it.
    environment.lifecycle().manage(new ExecutionClosingJob())

    AuthResource.createAdminUser()

    // The newest version of each workflow saved before versions recorded their lineage gets it
    // now, so a dataset's lineage has the workflows that read it already. Never in the way of
    // the service starting.
    try {
      val filled = WorkflowLineage.backfill(SqlServer.getInstance().createDSLContext())
      logger.info(s"Recorded the lineage of $filled workflow versions saved without it.")
    } catch {
      case NonFatal(failure) =>
        logger.warn("The lineage of workflow versions saved without it was not recorded.", failure)
    }

    // Set Cache-Control on static frontend asset responses.
    environment.getApplicationContext.addFilter(
      new FilterHolder(new StaticAssetCacheFilter),
      "/*",
      java.util.EnumSet.allOf(classOf[javax.servlet.DispatcherType])
    )

    // Route request logs through SLF4J, controlled by TEXERA_SERVICE_LOG_LEVEL.
    // TODO: replace with RequestLoggingFilter.register() from common/auth once Dropwizard is upgraded to 4.x
    val requestLogger = org.slf4j.LoggerFactory.getLogger("org.eclipse.jetty.server.RequestLog")
    environment.getApplicationContext.addFilter(
      new FilterHolder(new javax.servlet.Filter {
        override def init(filterConfig: javax.servlet.FilterConfig): Unit = {}
        override def doFilter(
            request: javax.servlet.ServletRequest,
            response: javax.servlet.ServletResponse,
            chain: javax.servlet.FilterChain
        ): Unit = {
          chain.doFilter(request, response)
          if (requestLogger.isInfoEnabled) {
            val req = request.asInstanceOf[javax.servlet.http.HttpServletRequest]
            val resp = response.asInstanceOf[javax.servlet.http.HttpServletResponse]
            requestLogger.info(
              s"""${req.getRemoteAddr} - "${req.getMethod} ${req.getRequestURI} ${req.getProtocol}" ${resp.getStatus}"""
            )
          }
        }
        override def destroy(): Unit = {}
      }),
      "/*",
      java.util.EnumSet.allOf(classOf[javax.servlet.DispatcherType])
    )
  }
}
