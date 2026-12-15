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
import org.apache.texera.dao.jooq.generated.enums.UserRoleEnum
import org.apache.texera.dao.jooq.generated.tables.pojos.User
import org.apache.texera.filespace.VersionPlace
import org.apache.texera.service.util.DownloadTokens.Download
import org.jose4j.jwt.consumer.InvalidJwtException
import org.jose4j.jwt.{JwtClaims, NumericDate}
import org.scalatest.flatspec.AnyFlatSpec
import org.scalatest.matchers.should.Matchers

import java.nio.charset.StandardCharsets.UTF_8
import java.util.Base64
import scala.jdk.CollectionConverters._

/**
  * The token of a download link is all that lets its holder read a file: what one names, how
  * long it works, and that nothing else is taken for one, nor one for anything else.
  */
class DownloadTokensSpec extends AnyFlatSpec with Matchers {

  private val version = VersionPlace("datasets", 7, 3)

  /** What a token says, as whoever holds it can read it. */
  private def claimsOf(token: String): JwtClaims =
    JwtClaims.parse(new String(Base64.getUrlDecoder.decode(token.split('.')(1)), UTF_8))

  // A token of this service's own secret, which says what a spec has it say.
  private def signed(change: JwtClaims => Unit): String = {
    val claims = new JwtClaims
    claims.setAudience("texera-file-download")
    claims.setSubject(version.toString)
    claims.setStringClaim("path", "data.csv")
    claims.setExpirationTimeMinutesInTheFuture(5)
    change(claims)
    JwtAuth.jwtToken(claims)
  }

  "A download token" should "lead to the file of the version it was made for" in {
    DownloadTokens.read(DownloadTokens.tokenFor(version, "raw/visits.csv")) shouldBe
      Some(Download(version, "raw/visits.csv"))

    val ofAModel = VersionPlace("models", 12, 1)
    DownloadTokens.read(DownloadTokens.tokenFor(ofAModel, "weights.pt")) shouldBe
      Some(Download(ofAModel, "weights.pt"))
  }

  it should "name a file whatever characters its name has" in {
    val accented = new String(Character.toChars(0xe9))
    val path = "r" + accented + "sum" + accented + "s/a file \"final\" 100% & more?.csv"

    DownloadTokens.read(DownloadTokens.tokenFor(version, path)) shouldBe
      Some(Download(version, path))
  }

  it should "say which file of which version, until when, and nothing else" in {
    val claims = claimsOf(DownloadTokens.tokenFor(version, "raw/visits.csv"))

    // Not who asked for the link, nor where the file space is.
    claims.getClaimNames.asScala.toSet shouldBe Set("aud", "sub", "path", "exp")
    claims.getSubject shouldBe "datasets/7/3"
    claims.getStringClaimValue("path") shouldBe "raw/visits.csv"
    claims.getAudience.asScala shouldBe Seq("texera-file-download")
  }

  it should "work for a quarter of an hour" in {
    DownloadTokens.LifetimeMinutes shouldBe 15
    val made = NumericDate.now().getValue

    val runsOut = claimsOf(DownloadTokens.tokenFor(version, "data.csv")).getExpirationTime.getValue

    (runsOut - made) should (be >= 15L * 60 - 2 and be <= 15L * 60 + 2)
  }

  it should "lead nowhere once it has run out" in {
    val ranOut = DownloadTokens.tokenFor(version, "data.csv", lifetimeMinutes = -1f)

    DownloadTokens.read(ranOut) shouldBe None
  }

  it should "not be made for what is no path of a file in a version" in {
    Seq("", "/data.csv", "raw//data.csv", "../data.csv", "raw/../data.csv", "raw/", ".", null)
      .foreach { path =>
        withClue(s"'$path': ") {
          an[IllegalArgumentException] should be thrownBy DownloadTokens.tokenFor(version, path)
        }
      }
  }

  it should "not be taken for a user's own token" in {
    // What lets one file be read lets nobody in: it names an audience, and a user's does not.
    an[InvalidJwtException] should be thrownBy
      JwtAuth.jwtConsumer.processToClaims(DownloadTokens.tokenFor(version, "data.csv"))
  }

  "What is no download token" should "lead nowhere" in {
    Seq(null, "", " ", "not-a-token", "a.b.c", "..").foreach { token =>
      withClue(s"'$token': ") {
        DownloadTokens.read(token) shouldBe None
      }
    }
  }

  it should "lead nowhere when it is a user's own token" in {
    val user = new User
    user.setUid(1)
    user.setName("someone")
    user.setEmail("someone@test.com")
    user.setRole(UserRoleEnum.ADMIN)

    DownloadTokens.read(JwtAuth.jwtToken(JwtAuth.jwtClaims(user))) shouldBe None
  }

  it should "lead nowhere when it is a download token that was changed" in {
    val Array(header, payload, signature) = DownloadTokens.tokenFor(version, "data.csv").split('.')
    val encoder = Base64.getUrlEncoder.withoutPadding

    // Another file under the signature of the first.
    val another = new String(Base64.getUrlDecoder.decode(payload), UTF_8)
      .replace("data.csv", "another.csv")
    another should include("another.csv")
    DownloadTokens.read(
      Seq(header, encoder.encodeToString(another.getBytes(UTF_8)), signature).mkString(".")
    ) shouldBe None

    // The same claims, said to need no signature.
    val unsigned = encoder.encodeToString("""{"alg":"none"}""".getBytes(UTF_8))
    DownloadTokens.read(s"$unsigned.$payload.") shouldBe None

    // Its signature cut short.
    DownloadTokens.read(Seq(header, payload, signature.dropRight(4)).mkString(".")) shouldBe None
  }

  it should "lead nowhere when it is signed by this service for something else" in {
    DownloadTokens.read(signed(_ => ())) shouldBe Some(Download(version, "data.csv"))

    DownloadTokens.read(signed(_.setAudience("another-service"))) shouldBe None
    DownloadTokens.read(signed(_.unsetClaim("aud"))) shouldBe None
  }

  it should "lead nowhere when it does not say until when it works" in {
    DownloadTokens.read(signed(_.unsetClaim("exp"))) shouldBe None
  }

  it should "lead nowhere when what it names is no version" in {
    Seq(
      "datasets/7",
      "datasets/7/3/4",
      "datasets/7/0",
      "datasets/0/3",
      "datasets/-7/3",
      "datasets/07/3",
      "datasets/seven/3",
      "datasets/7/99999999999",
      "environments/7/3",
      "mounts/7/3",
      "../datasets/7/3",
      ""
    ).foreach { place =>
      withClue(s"'$place': ") {
        DownloadTokens.read(signed(_.setSubject(place))) shouldBe None
      }
    }
    DownloadTokens.read(signed(_.unsetClaim("sub"))) shouldBe None
  }

  it should "lead nowhere when what it names is no path of a file in a version" in {
    Seq("", "/data.csv", "raw//data.csv", "../data.csv", "raw/../../data.csv", "raw/", ".")
      .foreach { path =>
        withClue(s"'$path': ") {
          DownloadTokens.read(signed(_.setStringClaim("path", path))) shouldBe None
        }
      }
    DownloadTokens.read(signed(_.unsetClaim("path"))) shouldBe None
    // A path that is no text.
    DownloadTokens.read(signed(_.setClaim("path", Integer.valueOf(5)))) shouldBe None
    DownloadTokens.read(signed(_.setStringListClaim("path", "raw", "data.csv"))) shouldBe None
  }
}
