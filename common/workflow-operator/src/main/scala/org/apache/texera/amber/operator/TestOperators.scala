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

package org.apache.texera.amber.operator

import org.apache.commons.vfs2.FileNotFoundException
import org.apache.texera.amber.core.executor.InputVersion
import org.apache.texera.amber.core.storage.{
  FileResolver,
  RepositoryVersionResolver,
  ScanFileResolver
}
import org.apache.texera.amber.core.tuple.{Attribute, AttributeType}
import org.apache.texera.amber.core.workflow.{
  BoundEnvironment,
  EnvironmentBuild,
  PythonEnvironmentRef
}
import org.apache.texera.amber.operator.aggregate.{
  AggregateOpDesc,
  AggregationFunction,
  AggregationOperation
}
import org.apache.texera.amber.operator.hashJoin.HashJoinOpDesc
import org.apache.texera.amber.operator.keywordSearch.KeywordSearchOpDesc
import org.apache.texera.amber.operator.source.scan.csv.CSVScanSourceOpDesc
import org.apache.texera.amber.operator.source.scan.json.JSONLScanSourceOpDesc
import org.apache.texera.amber.operator.udf.python.PythonUDFOpDescV2
import org.apache.texera.amber.operator.udf.python.source.PythonUDFSourceOpDescV2
import org.apache.texera.common.python.{BuildPlace, BuiltinEnvironments}

import java.net.URI
import java.nio.charset.StandardCharsets
import java.nio.file.{Files, Path, Paths}
import java.security.MessageDigest
import java.util.HexFormat

object TestOperators {

  /**
    * The URI of a fixture file on the local disk.
    *
    * @throws FileNotFoundException if there is no such file
    */
  def localFileUri(path: String): URI = {
    val filePath = Paths.get(path)
    if (!Files.exists(filePath)) {
      throw new FileNotFoundException(s"Local file $path does not exist")
    }
    filePath.toUri
  }

  /**
    * Resolves the fixture files the scan operators below read: a path on the local disk, or the
    * `file:` URI one of them was already given. Tests hand this to the compiler in place of a
    * user's resolver, which knows nothing about local files.
    */
  val fixtureFileResolver: ScanFileResolver = fileName =>
    if (FileResolver.isFileResolved(fileName)) new URI(fileName) else localFileUri(fileName)

  /**
    * The dataset and model versions `fixtureRepositoryResolver` pins, each to its place in the
    * file space.
    */
  val fixtureRepositoryVersions: Map[String, String] = Map(
    "/dataset/owner@x.com/sales/v1" -> "datasets/1/1",
    "/model/owner@x.com/iris/v2" -> "models/2/2"
  )

  /**
    * Pins the versions above, as a user's resolver pins the versions that user may read; tests
    * hand it to the compiler in place of one, which needs a database. Any other version is
    * refused, as one that does not exist or that the user may not read is.
    */
  val fixtureRepositoryResolver: RepositoryVersionResolver = versionPath =>
    fixtureRepositoryVersions
      .get(versionPath)
      .map(InputVersion(versionPath, _))
      .getOrElse(throw new FileNotFoundException(s"Version $versionPath not found."))

  /** The build of Default's version 1 that `fixtureEnvironment` binds every operator on. */
  val fixtureDefaultBuild: EnvironmentBuild = fixtureBuild("default", 1)

  /**
    * Binds what a Python operator asks for as a user's resolver does, which needs a database:
    * to a version 1 of the environment its user picked, of the one that comes with Texera it
    * needs, or of Default, each with a build of its own on Default's, at its place. Tests hand
    * it to the compiler; a unit that runs Python locally (environments.unit.python = "local")
    * runs its one Python for each.
    */
  def fixtureEnvironment(requested: PythonEnvironmentRef.Requested): BoundEnvironment =
    requested match {
      case PythonEnvironmentRef.Requested(Some(rid), _) =>
        BoundEnvironment(
          s"environment $rid",
          rid,
          1,
          Seq(fixtureBuild(s"picked-$rid", rid), fixtureDefaultBuild)
        )
      case PythonEnvironmentRef.Requested(None, Some(key)) if key != BuiltinEnvironments.Default =>
        // Default's is 1, as the catalog makes Default first.
        val rid = BuiltinEnvironments.all.indexWhere(_.key == key) + 2
        BoundEnvironment(
          BuiltinEnvironments.get(key).fold(key)(_.name),
          rid,
          1,
          Seq(fixtureBuild(key, rid), fixtureDefaultBuild)
        )
      case _ => BoundEnvironment("Default", 1, 1, Seq(fixtureDefaultBuild))
    }

  // The build of version 1 of environment `rid` whose key is the digest of `label`, at its place.
  private def fixtureBuild(label: String, rid: Int): EnvironmentBuild = {
    val hex = HexFormat
      .of()
      .formatHex(
        MessageDigest.getInstance("SHA-256").digest(label.getBytes(StandardCharsets.UTF_8))
      )
    EnvironmentBuild(hex, BuildPlace.of(rid, 1, "cpu", "x86_64", hex))
  }

  val parentDir = Path
    .of(sys.env.getOrElse("TEXERA_HOME", "."))
    .resolve("common")
    .resolve("workflow-operator")
    .toRealPath()
    .toString
  val CountrySalesSmallCsvPath = s"$parentDir/src/test/resources/country_sales_small.csv"
  val CountrySalesMediumCsvPath = s"$parentDir/src/test/resources/country_sales_medium.csv"
  val CountrySalesHeaderlessSmallCsvPath =
    s"$parentDir/src/test/resources/country_sales_headerless_small.csv"
  val CountrySalesHeaderlessMultiLineDataCsvPath =
    s"$parentDir/src/test/resources/country_sales_headerless_small_multi_line.csv"
  val CountrySalesSmallMultiLineCsvPath =
    s"$parentDir/src/test/resources/country_sales_small_multi_line.csv"
  val CountrySalesSmallMultiLineCustomDelimiterCsvPath =
    s"$parentDir/src/test/resources/country_sales_headerless_small_multi_line_custom_delimiter.csv"
  val smallJsonLPath =
    s"$parentDir/src/test/resources/100.jsonl"
  val mediumJsonLPath =
    s"$parentDir/src/test/resources/1000.jsonl"
  val TestTextFilePath: String = s"$parentDir/src/test/resources/line_numbers.txt"
  val TestCRLFTextFilePath: String = s"$parentDir/src/test/resources/line_numbers_crlf.txt"
  val TestNumbersFilePath: String = s"$parentDir/src/test/resources/numbers.txt"

  def headerlessSmallCsvScanOpDesc(): CSVScanSourceOpDesc = {
    getCsvScanOpDesc(CountrySalesHeaderlessSmallCsvPath, header = false)
  }

  def headerlessSmallMultiLineDataCsvScanOpDesc(): CSVScanSourceOpDesc = {
    getCsvScanOpDesc(
      CountrySalesHeaderlessMultiLineDataCsvPath,
      header = false
    )
  }

  def smallCsvScanOpDesc(): CSVScanSourceOpDesc = {
    getCsvScanOpDesc(CountrySalesSmallCsvPath, header = true)
  }

  def smallJSONLScanOpDesc(): JSONLScanSourceOpDesc = {
    getJSONLScanOpDesc(smallJsonLPath)
  }

  def mediumFlattenJSONLScanOpDesc(): JSONLScanSourceOpDesc = {
    getJSONLScanOpDesc(mediumJsonLPath, flatten = true)
  }

  def getCsvScanOpDesc(
      fileName: String,
      header: Boolean
  ): CSVScanSourceOpDesc = {
    val csvHeaderlessOp = new CSVScanSourceOpDesc()
    csvHeaderlessOp.fileName = Some(fileName)
    csvHeaderlessOp.customDelimiter = Some(",")
    csvHeaderlessOp.hasHeader = header
    csvHeaderlessOp.setResolvedFileName(localFileUri(fileName))
    csvHeaderlessOp

  }

  def getJSONLScanOpDesc(fileName: String, flatten: Boolean = false): JSONLScanSourceOpDesc = {
    val jsonlOp = new JSONLScanSourceOpDesc
    jsonlOp.fileName = Some(fileName)
    jsonlOp.flatten = flatten
    jsonlOp.setResolvedFileName(localFileUri(fileName))
    jsonlOp
  }

  def joinOpDesc(buildAttrName: String, probeAttrName: String): HashJoinOpDesc[String] = {
    val joinOp = new HashJoinOpDesc[String]()
    joinOp.buildAttributeName = buildAttrName
    joinOp.probeAttributeName = probeAttrName
    joinOp
  }

  def mediumCsvScanOpDesc(): CSVScanSourceOpDesc = {
    getCsvScanOpDesc(CountrySalesMediumCsvPath, header = true)
  }

  def keywordSearchOpDesc(attribute: String, keywordToSearch: String): KeywordSearchOpDesc = {
    val keywordSearchOp = new KeywordSearchOpDesc()
    keywordSearchOp.attribute = attribute
    keywordSearchOp.keyword = keywordToSearch
    keywordSearchOp
  }

  def aggregateAndGroupByDesc(
      attributeToAggregate: String,
      aggFunction: AggregationFunction,
      groupByAttributes: List[String]
  ): AggregateOpDesc = {
    val aggOp = new AggregateOpDesc()
    val aggFunc = new AggregationOperation()
    aggFunc.aggFunction = aggFunction
    aggFunc.attribute = attributeToAggregate
    aggFunc.resultAttribute = "aggregate-result"
    aggOp.aggregations = List(aggFunc)
    aggOp.groupByKeys = groupByAttributes
    aggOp
  }

  def pythonOpDesc(): PythonUDFOpDescV2 = {
    val udf = new PythonUDFOpDescV2()
    udf.workers = 1
    udf.retainInputColumns = true
    udf.code = """
        |from pytexera import *
        |
        |class ProcessTupleOperator(UDFOperatorV2):
        |    @overrides
        |    def process_tuple(self, tuple_: Tuple, port: int) -> Iterator[Optional[TupleLike]]:
        |        yield tuple_
        |""".stripMargin
    udf
  }

  def pythonSourceOpDesc(numTuple: Int): PythonUDFSourceOpDescV2 = {
    val udf = new PythonUDFSourceOpDescV2()
    udf.workers = 1
    udf.columns = List(new Attribute("field_1", AttributeType.STRING))
    udf.code = s"""
                 |from pytexera import *
                 |
                 |class UDFSourceOperator(UDFSourceOperator):
                 |    @overrides
                 |    def produce(self) -> Iterator[Union[TupleLike, TableLike, None]]:
                 |        for i in range($numTuple):
                 |          yield {'field_1': str(i) }
                 |""".stripMargin
    udf
  }

  // Emits `numTuple` rows with a "Region" column, sleeping `delaySeconds`
  // between rows.
  def slowRegionSourceOpDesc(numTuple: Int, delaySeconds: Double): PythonUDFSourceOpDescV2 = {
    val udf = new PythonUDFSourceOpDescV2()
    udf.workers = 1
    udf.columns = List(new Attribute("Region", AttributeType.STRING))
    udf.code = s"""
                 |from pytexera import *
                 |import time
                 |
                 |class UDFSourceOperator(UDFSourceOperator):
                 |    @overrides
                 |    def produce(self) -> Iterator[Union[TupleLike, TableLike, None]]:
                 |        for i in range($numTuple):
                 |            time.sleep($delaySeconds)
                 |            yield {'Region': 'Asia'}
                 |""".stripMargin
    udf
  }

}
