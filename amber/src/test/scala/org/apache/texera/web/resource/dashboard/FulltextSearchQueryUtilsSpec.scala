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

package org.apache.texera.web.resource.dashboard

import org.jooq.impl.{DSL => JDSL}
import org.jooq.{Condition, Field, SQLDialect}
import org.scalatest.BeforeAndAfter
import org.scalatest.flatspec.AnyFlatSpec
import org.scalatest.matchers.should.Matchers

import java.sql.Timestamp
import java.text.{ParseException, SimpleDateFormat}
import java.util.concurrent.TimeUnit

class FulltextSearchQueryUtilsSpec extends AnyFlatSpec with Matchers with BeforeAndAfter {

  // jOOQ render context (Postgres dialect to match production renderers).
  private val ctx = JDSL.using(SQLDialect.POSTGRES)

  private def sqlOf(c: Condition): String = ctx.renderInlined(c)

  // The `usePgroonga` flag is shared mutable global state — restore it
  // around every test so a failed assertion in the fallback branch can't
  // leave the rest of the suite running against the wrong branch.
  private val pgroongaDefault = FulltextSearchQueryUtils.usePgroonga
  after { FulltextSearchQueryUtils.usePgroonga = pgroongaDefault }

  // -- getFullTextSearchFilter ------------------------------------------------

  "getFullTextSearchFilter" should "return noCondition when fields list is empty" in {
    val cond = FulltextSearchQueryUtils.getFullTextSearchFilter(Seq("anything"), List.empty)
    sqlOf(cond) shouldBe sqlOf(JDSL.noCondition())
  }

  it should "return noCondition when all keywords are empty strings" in {
    val field: Field[String] = JDSL.field("name", classOf[String])
    val cond = FulltextSearchQueryUtils.getFullTextSearchFilter(Seq(""), List(field))
    sqlOf(cond) shouldBe sqlOf(JDSL.noCondition())
  }

  it should "return noCondition when all keywords contain only whitespace" in {
    val field: Field[String] = JDSL.field("name", classOf[String])
    val cond = FulltextSearchQueryUtils.getFullTextSearchFilter(Seq("   ", "\t"), List(field))
    sqlOf(cond) shouldBe sqlOf(JDSL.noCondition())
  }

  it should "emit a pgroonga fuzzy-match expression when usePgroonga is true" in {
    FulltextSearchQueryUtils.usePgroonga = true
    val name: Field[String] = JDSL.field("name", classOf[String])
    val desc: Field[String] = JDSL.field("description", classOf[String])
    val cond = FulltextSearchQueryUtils.getFullTextSearchFilter(
      Seq("alpha", "beta"),
      List(name, desc)
    )
    val sql = sqlOf(cond)
    sql should include("&@~")
    sql should include("pgroonga_condition")
    sql should include("fuzzy_max_distance_ratio")
    // Field COALESCE chain — joined with " || ' ' || " across all fields.
    sql should include("COALESCE")
  }

  it should "emit a to_tsvector / to_tsquery chain when usePgroonga is false" in {
    FulltextSearchQueryUtils.usePgroonga = false
    val name: Field[String] = JDSL.field("name", classOf[String])
    val cond = FulltextSearchQueryUtils.getFullTextSearchFilter(
      Seq("hello world", "goodbye"),
      List(name)
    )
    val sql = sqlOf(cond)
    sql should include("to_tsvector")
    sql should include("to_tsquery")
    // Multi-word keyword "hello world" should produce "hello & world" inside
    // the tsquery; this is what makes the fallback path act like an AND
    // across tokens of the same keyword.
    sql should include("hello & world")
  }

  // -- getFullTextSearchFilterAcross ------------------------------------------

  private val nameField: Field[String] = JDSL.field("name", classOf[String])
  private val descriptionField: Field[String] = JDSL.field("description", classOf[String])
  private val contentField: Field[String] = JDSL.field("content", classOf[String])

  // A workflow's columns as its two indexes hold them: the name and the description of its
  // resource row in one, its own content in the other.
  private val nameAndDescription = "COALESCE(name, '') || ' ' || COALESCE(description, '')"
  private val content = "COALESCE(content, '')"
  // The id of the row a search is about, and the id that it is in the table of each index.
  private val rowId: Field[Integer] = JDSL.field("wid", classOf[Integer])
  private val resourceIndex = FulltextSearchQueryUtils.IndexedColumns(
    JDSL.table("resource"),
    JDSL.field("rid", classOf[Integer]),
    List(nameField, descriptionField)
  )
  private val workflowIndex = FulltextSearchQueryUtils.IndexedColumns(
    JDSL.table("workflow"),
    JDSL.field("wid", classOf[Integer]),
    List(contentField)
  )
  private val twoGroups = Seq(resourceIndex, workflowIndex)

  /** One term asked of the columns of one index, as PGroonga is asked it: for the rows that hold it. */
  private def askedOf(index: FulltextSearchQueryUtils.IndexedColumns, term: String): Condition = {
    val columns = if (index eq resourceIndex) nameAndDescription else content
    rowId.in(
      JDSL
        .select(index.key)
        .from(index.table)
        .where(
          JDSL.condition(
            s"($columns) &@~ pgroonga_condition(?, fuzzy_max_distance_ratio => 0.34)",
            term
          )
        )
    )
  }

  /** One term found in either of `twoGroups`. */
  private def found(term: String): Condition =
    askedOf(resourceIndex, term).or(askedOf(workflowIndex, term))

  private def occurrences(sql: String, part: String): Int =
    sql.sliding(part.length).count(_ == part)

  "getFullTextSearchFilterAcross" should "return noCondition without a column or without a keyword" in {
    FulltextSearchQueryUtils.usePgroonga = true
    val nothing = sqlOf(JDSL.noCondition())
    sqlOf(
      FulltextSearchQueryUtils.getFullTextSearchFilterAcross(Seq("anything"), rowId, Seq.empty)
    ) shouldBe nothing
    sqlOf(
      FulltextSearchQueryUtils.getFullTextSearchFilterAcross(
        Seq("anything"),
        rowId,
        Seq(resourceIndex.copy(columns = Nil), workflowIndex.copy(columns = Nil))
      )
    ) shouldBe nothing
    sqlOf(
      FulltextSearchQueryUtils.getFullTextSearchFilterAcross(Seq("", "  \t"), rowId, twoGroups)
    ) shouldBe nothing
  }

  it should "be getFullTextSearchFilter over the columns when one group holds them all" in {
    FulltextSearchQueryUtils.usePgroonga = true
    val keywords = Seq("alpha", "beta")
    val oneExpression = sqlOf(
      FulltextSearchQueryUtils.getFullTextSearchFilter(keywords, List(nameField, descriptionField))
    )
    sqlOf(
      FulltextSearchQueryUtils.getFullTextSearchFilterAcross(keywords, rowId, Seq(resourceIndex))
    ) shouldBe oneExpression
    // A group with no column is no group, so this is one group too.
    sqlOf(
      FulltextSearchQueryUtils.getFullTextSearchFilterAcross(
        keywords,
        rowId,
        Seq(workflowIndex.copy(columns = Nil), resourceIndex)
      )
    ) shouldBe oneExpression
    // The whole query in one expression, which is what its one index answers.
    occurrences(oneExpression, "pgroonga_condition(") shouldBe 1
    oneExpression should include(s"($nameAndDescription) &@~ pgroonga_condition('alpha beta'")
  }

  it should "be getFullTextSearchFilter over all the columns when PGroonga is off, however many groups hold them" in {
    // The embedded database of the tests has no index to match, so one expression over every
    // column asks what the indexed form asks.
    FulltextSearchQueryUtils.usePgroonga = false
    val keywords = Seq("hello world", "goodbye")
    val sql =
      sqlOf(FulltextSearchQueryUtils.getFullTextSearchFilterAcross(keywords, rowId, twoGroups))
    sql shouldBe sqlOf(
      FulltextSearchQueryUtils.getFullTextSearchFilter(
        keywords,
        List(nameField, descriptionField, contentField)
      )
    )
    sql should include(s"to_tsvector('english', $nameAndDescription || ' ' || $content)")
    sql should include("hello & world")
    sql should not include "pgroonga_condition"
  }

  it should "ask a term of each group in an expression of its own, and find it in any of them" in {
    FulltextSearchQueryUtils.usePgroonga = true
    val sql =
      sqlOf(FulltextSearchQueryUtils.getFullTextSearchFilterAcross(Seq("alpha"), rowId, twoGroups))
    sql shouldBe sqlOf(found("alpha"))
    sql should include(
      s"($nameAndDescription) &@~ pgroonga_condition('alpha', fuzzy_max_distance_ratio => 0.34)"
    )
    sql should include(
      s"($content) &@~ pgroonga_condition('alpha', fuzzy_max_distance_ratio => 0.34)"
    )
    occurrences(sql, " or ") shouldBe 1
    // Each index is asked for the ids of the rows that hold the term.
    sql should include("wid in (select rid from resource where")
    sql should include("wid in (select wid from workflow where")
    // No expression spans the two groups: one that did would match neither index.
    sql should not include s"COALESCE(description, '') || ' ' || $content"
  }

  it should "require every term, whichever group each is found in" in {
    FulltextSearchQueryUtils.usePgroonga = true
    // Two keywords and three terms: a keyword of several words is several terms.
    val sql = sqlOf(
      FulltextSearchQueryUtils.getFullTextSearchFilterAcross(
        Seq("alpha", " beta  gamma "),
        rowId,
        twoGroups
      )
    )
    // Each term is found in one group or the other, and all three are.
    Seq("alpha", "beta", "gamma").foreach(term => sql should include(sqlOf(found(term))))
    occurrences(sql, "pgroonga_condition(") shouldBe 6
    occurrences(sql, " or ") shouldBe 3
    occurrences(sql, " and ") shouldBe 2
  }

  it should "find either of the alternatives a literal OR parts, and not search for the OR" in {
    FulltextSearchQueryUtils.usePgroonga = true
    val sql = sqlOf(
      FulltextSearchQueryUtils.getFullTextSearchFilterAcross(
        Seq("alpha OR beta gamma"),
        rowId,
        twoGroups
      )
    )
    // `beta gamma` is one alternative: both terms, as a unit, in either order.
    sql should (include(sqlOf(found("beta").and(found("gamma")))) or
      include(sqlOf(found("gamma").and(found("beta")))))
    // `alpha` is the other, found in either group.
    sql should include(sqlOf(askedOf(resourceIndex, "alpha")))
    sql should include(sqlOf(askedOf(workflowIndex, "alpha")))
    occurrences(sql, "pgroonga_condition(") shouldBe 6
    occurrences(sql, " and ") shouldBe 1
    // One `or` between the two groups for each of the three terms, and one between the alternatives.
    occurrences(sql, " or ") shouldBe 4
    sql should not include "pgroonga_condition('OR'"
  }

  it should "part nothing with an OR that has no term on one side" in {
    FulltextSearchQueryUtils.usePgroonga = true
    val alpha = sqlOf(found("alpha"))
    Seq("OR alpha", "alpha OR", "alpha OR OR").foreach { keyword =>
      sqlOf(
        FulltextSearchQueryUtils.getFullTextSearchFilterAcross(Seq(keyword), rowId, twoGroups)
      ) shouldBe alpha
    }
    // An OR with nothing on either side is a word to find, and never a search that finds everything.
    sqlOf(
      FulltextSearchQueryUtils.getFullTextSearchFilterAcross(Seq("OR"), rowId, twoGroups)
    ) shouldBe sqlOf(found("OR"))
  }

  it should "hand each term to PGroonga as a value, not as a piece of the statement" in {
    FulltextSearchQueryUtils.usePgroonga = true
    val sql = sqlOf(
      FulltextSearchQueryUtils.getFullTextSearchFilterAcross(Seq("o'brien"), rowId, twoGroups)
    )
    // The quote is escaped as the quote of a literal, so the term cannot end the literal it is in.
    occurrences(sql, "pgroonga_condition('o''brien', fuzzy_max_distance_ratio => 0.34)") shouldBe 2
  }

  // -- getContainsFilter ------------------------------------------------------

  "getContainsFilter" should "OR together field-equality checks for each unique value" in {
    val field: Field[Integer] = JDSL.field("uid", classOf[Integer])
    val values = new java.util.ArrayList[Integer]()
    values.add(1)
    values.add(2)
    values.add(2) // duplicate — set conversion should collapse it
    val cond = FulltextSearchQueryUtils.getContainsFilter(values, field)
    val sql = sqlOf(cond)
    sql should include("uid = 1")
    sql should include("uid = 2")
    sql should include(" or ")
    // Duplicate dedup: only two distinct equality clauses, so exactly one
    // ` or ` separator. (Render strips into a single chained OR.)
    sql.split(" or ").length shouldBe 2
  }

  it should "return noCondition for an empty values list" in {
    val field: Field[Integer] = JDSL.field("uid", classOf[Integer])
    val empty = new java.util.ArrayList[Integer]()
    val cond = FulltextSearchQueryUtils.getContainsFilter(empty, field)
    sqlOf(cond) shouldBe sqlOf(JDSL.noCondition())
  }

  // -- getDateFilter ----------------------------------------------------------

  "getDateFilter" should "produce a BETWEEN-shaped predicate for both endpoints" in {
    val field: Field[Timestamp] = JDSL.field("created_at", classOf[Timestamp])
    val cond = FulltextSearchQueryUtils.getDateFilter("2026-01-01", "2026-01-31", field)
    val sql = sqlOf(cond)
    sql should include("between")
    sql should include("2026-01-01 00:00:00")
    // The end timestamp is bumped to "+1 day - 1ms" so a range ending on a
    // calendar date is inclusive through end-of-day. JOOQ renders the
    // Timestamp millis as `.999`.
    sql should include("2026-01-31 23:59:59")
  }

  it should "default to the open-ended sentinel dates when one endpoint is empty" in {
    val field: Field[Timestamp] = JDSL.field("created_at", classOf[Timestamp])
    val onlyEnd = FulltextSearchQueryUtils.getDateFilter("", "2026-01-31", field)
    sqlOf(onlyEnd) should include("1970-01-01")

    val onlyStart = FulltextSearchQueryUtils.getDateFilter("2026-01-01", "", field)
    // 9999-12-31 is the "no end" sentinel; for this case the code skips the
    // +1-day bump (rendering the date as-is).
    sqlOf(onlyStart) should include("9999-12-31")
  }

  it should "return noCondition when both endpoints are empty" in {
    val field: Field[Timestamp] = JDSL.field("created_at", classOf[Timestamp])
    val cond = FulltextSearchQueryUtils.getDateFilter("", "", field)
    sqlOf(cond) shouldBe sqlOf(JDSL.noCondition())
  }

  it should "throw ParseException for a malformed start date" in {
    val field: Field[Timestamp] = JDSL.field("created_at", classOf[Timestamp])
    a[ParseException] should be thrownBy
      FulltextSearchQueryUtils.getDateFilter("not-a-date", "2026-01-31", field)
  }

  // Sanity check that the SimpleDateFormat used inside getDateFilter parses
  // the documented format — guards against a future locale-dependent bug.
  it should "accept the documented yyyy-MM-dd format" in {
    val parsed = new SimpleDateFormat("yyyy-MM-dd").parse("2026-01-01")
    val ts = new Timestamp(parsed.getTime + TimeUnit.DAYS.toMillis(0))
    ts.getTime should be > 0L
  }

  // -- getOperatorsFilter -----------------------------------------------------

  "getOperatorsFilter" should "build a case-insensitive LIKE pattern around \"operatorType\":\"$op\"" in {
    val field: Field[String] = JDSL.field("content", classOf[String])
    val ops = new java.util.ArrayList[String]()
    ops.add("CSVScan")
    ops.add("CSVScan") // duplicate
    val cond = FulltextSearchQueryUtils.getOperatorsFilter(ops, field)
    val sql = sqlOf(cond)
    sql.toLowerCase should include("ilike")
    // The pattern wraps the operator name in the literal JSON shape that
    // appears in workflow.content blobs — including the surrounding quotes.
    sql should include("\"operatorType\":\"CSVScan\"")
    // De-duplication: only one ILIKE term despite two inputs.
    sql.toLowerCase.split("ilike").length shouldBe 2
  }

  it should "OR together patterns for distinct operators" in {
    val field: Field[String] = JDSL.field("content", classOf[String])
    val ops = new java.util.ArrayList[String]()
    ops.add("CSVScan")
    ops.add("Filter")
    val cond = FulltextSearchQueryUtils.getOperatorsFilter(ops, field)
    val sql = sqlOf(cond)
    sql should include("CSVScan")
    sql should include("Filter")
    sql.toLowerCase should include(" or ")
  }
}
