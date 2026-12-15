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

package org.apache.texera.service.util

import org.apache.texera.auth.JwtAuth
import org.apache.texera.filespace.VersionPlace
import org.jose4j.jwa.AlgorithmConstraints
import org.jose4j.jwa.AlgorithmConstraints.ConstraintType
import org.jose4j.jws.AlgorithmIdentifiers.HMAC_SHA256
import org.jose4j.jwt.JwtClaims
import org.jose4j.jwt.consumer.{InvalidJwtException, JwtConsumer, JwtConsumerBuilder}
import org.jose4j.keys.HmacKey

import java.nio.charset.StandardCharsets
import scala.util.Try

/**
  * The tokens of download links (design/file-space.md).
  *
  * A file of a dataset or of a model is downloaded from the file service itself, by a link
  * that carries a token in place of the reader's own: whoever holds the link reads that one
  * file of that one version, for a quarter of an hour. The service makes a link for a reader
  * it has checked, as it had the storage sign one before.
  *
  * A token is a JWT signed with the secret the services share (`auth.jwt.256-bit-secret`), so
  * any replica of the file service reads what another made. It names an audience, which a
  * user's token does not: neither is taken for the other.
  */
object DownloadTokens {

  /** How long a link works. */
  val LifetimeMinutes = 15

  private val Audience = "texera-file-download"
  private val PathClaim = "path"

  /** One file of one version: what a link leads to. */
  final case class Download(version: VersionPlace, path: String)

  private val consumer: JwtConsumer = new JwtConsumerBuilder()
    .setAllowedClockSkewInSeconds(30)
    .setRequireExpirationTime()
    .setRequireSubject()
    .setExpectedAudience(Audience)
    .setJwsAlgorithmConstraints(new AlgorithmConstraints(ConstraintType.PERMIT, HMAC_SHA256))
    .setVerificationKey(new HmacKey(JwtAuth.TOKEN_SECRET.getBytes(StandardCharsets.UTF_8)))
    .setRelaxVerificationKeyValidation()
    .build()

  /**
    * A token for `path` of `version`, which works for [[LifetimeMinutes]].
    *
    * @param lifetimeMinutes how long it works: a spec makes one that has run out
    * @throws IllegalArgumentException if `path` is not a path in a version
    */
  def tokenFor(
      version: VersionPlace,
      path: String,
      lifetimeMinutes: Float = LifetimeMinutes.toFloat
  ): String = {
    VersionPlace.names(path)
    val claims = new JwtClaims
    claims.setAudience(Audience)
    claims.setSubject(version.toString)
    claims.setStringClaim(PathClaim, path)
    claims.setExpirationTimeMinutesInTheFuture(lifetimeMinutes)
    JwtAuth.jwtToken(claims)
  }

  /**
    * What `token` leads to: None for one this service did not make, one that has run out, and
    * anything else that is no download token, a user's own token among them.
    */
  def read(token: String): Option[Download] =
    Option(token).filter(_.nonEmpty).flatMap { written =>
      try {
        val claims = consumer.processToClaims(written)
        for {
          version <- VersionPlace.parse(claims.getSubject)
          path <- Option(claims.getStringClaimValue(PathClaim))
          if Try(VersionPlace.names(path)).isSuccess
        } yield Download(version, path)
      } catch {
        case _: InvalidJwtException => None
        // A claim of another type than a download token has.
        case _: org.jose4j.jwt.MalformedClaimException => None
      }
    }
}
