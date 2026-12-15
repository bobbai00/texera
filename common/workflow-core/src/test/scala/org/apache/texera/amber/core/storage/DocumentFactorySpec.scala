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

package org.apache.texera.amber.core.storage

import org.apache.texera.amber.core.storage.model.{ReadonlyLocalFileDocument, VirtualDocument}
import org.apache.iceberg.catalog.TableIdentifier
import org.apache.texera.amber.core.storage.result.ResultSchema
import org.apache.texera.amber.core.storage.result.iceberg.IcebergDocument
import org.apache.texera.amber.core.tuple.{AttributeType, Schema, Tuple}
import org.apache.texera.amber.core.virtualidentity.{
  ExecutionIdentity,
  OperatorIdentity,
  PhysicalOpIdentity,
  WorkflowIdentity
}
import org.apache.texera.amber.core.workflow.{GlobalPortIdentity, PortIdentity}
import org.apache.texera.amber.util.IcebergUtil
import org.scalatest.BeforeAndAfterAll
import org.scalatest.flatspec.AnyFlatSpec
import org.scalatest.matchers.should.Matchers

import java.io.FileNotFoundException
import java.net.URI
import java.nio.charset.StandardCharsets.UTF_8
import java.nio.file.{Files, Path}
import java.util.UUID
import scala.jdk.StreamConverters._

/**
  * Unit tests for `DocumentFactory`.
  *
  * The first group pins `createOrReuseDocument`, the create-or-reuse decision
  * behind output-port storage provisioning, using injected `exists`/`open`/`create`
  * spies -- no iceberg backend, no live region.
  *
  * The remaining groups exercise the scheme-dispatch surface of
  * `openReadonlyDocument` / `openDocument` / `createDocument` / `documentExists`:
  * the dataset / file / vfs scheme arms, the unsupported-scheme guards, and the
  * vfs create/open/exists happy paths against a local Hadoop-backed Iceberg
  * catalog installed via [[LocalHadoopIcebergCatalog]].
  */
class DocumentFactorySpec extends AnyFlatSpec with Matchers with BeforeAndAfterAll {

  private val uri = new URI("vfs:///wf/result/loop-end")
  private val schema = Schema()

  override def beforeAll(): Unit = {
    super.beforeAll()
    // "wh-test" is registered explicitly so the warehouse-scoped case resolves to
    // this local catalog instead of reaching for a live REST catalog under the
    // default (`rest`) config -- otherwise the case would pass or fail according to
    // the machine's catalog type rather than the code under test.
    LocalHadoopIcebergCatalog.ensure("wh-test")
    // The namespaces of the executions whose tables the specs make, as the Dashboard service
    // makes them before an execution starts: the engine makes none.
    for (warehouse <- Seq(None, Some("wh-test")); eid <- Seq(0L, 345L, 346L, 348L, 349L, 350L))
      IcebergUtil.createNamespace(
        IcebergCatalogInstance.getInstance(warehouse),
        ExecutionNamespace.of(eid)
      )
  }

  // ---------------------------------------------------------------------------
  // createOrReuseDocument
  // ---------------------------------------------------------------------------

  private def stubDoc: VirtualDocument[Tuple] =
    new VirtualDocument[Tuple] {
      override def getURI: URI = uri
      override def clear(): Unit = ()
    }
  private val opened: VirtualDocument[_] = stubDoc
  private val created: VirtualDocument[_] = stubDoc

  /** Run with spies; return (document handed back, which path was taken). */
  private def run(reuseExisting: Boolean, exists: Boolean): (VirtualDocument[_], String) = {
    var path = ""
    val doc = DocumentFactory.createOrReuseDocument(
      uri,
      schema,
      reuseExisting,
      _ => exists,
      _ => { path = "open"; opened },
      (_, _) => { path = "create"; created }
    )
    (doc, path)
  }

  "createOrReuseDocument" should
    "open and return the existing document when the port reuses storage and one exists" in {
    val (doc, path) = run(reuseExisting = true, exists = true)
    path shouldBe "open"
    doc should be theSameInstanceAs opened
  }

  it should "create when the port reuses storage but none exists yet" in {
    val (doc, path) = run(reuseExisting = true, exists = false)
    path shouldBe "create"
    doc should be theSameInstanceAs created
  }

  it should "always create when the port does not reuse storage, even if one exists" in {
    val (doc, path) = run(reuseExisting = false, exists = true)
    path shouldBe "create"
    doc should be theSameInstanceAs created
  }

  it should "not probe existence when the port does not reuse storage" in {
    var probed = false
    DocumentFactory.createOrReuseDocument(
      uri,
      schema,
      reuseExisting = false,
      _ => { probed = true; true },
      _ => opened,
      (_, _) => created
    )
    probed shouldBe false
  }

  // ---------------------------------------------------------------------------
  // openReadonlyDocument -- scheme dispatch
  // ---------------------------------------------------------------------------

  /** A folder that stands for the file space, as a service that only reads it has it. */
  private def withFileSpace[T](test: Path => T): T = {
    val space = Files.createTempDirectory("doc-factory-space-")
    try test(space)
    finally Files.walk(space).toScala(Seq).reverse.foreach(Files.delete)
  }

  private def put(space: Path, place: String, said: String): Path = {
    val file = place.split("/").foldLeft(space)(_.resolve(_))
    Files.createDirectories(file.getParent)
    Files.write(file, said.getBytes(UTF_8))
  }

  "openReadonlyDocument" should "open a dataset's file where the file space has it" in
    withFileSpace { space =>
      val file = put(space, "datasets/7/3/raw/visits.csv", "id,name")

      val doc =
        DocumentFactory.openReadonlyDocument(new URI("dataset:///7/3/raw/visits.csv"), space)
      doc shouldBe a[ReadonlyLocalFileDocument]
      // The file itself: nothing is fetched, and nothing is copied.
      doc.getURI shouldBe file.toUri
      doc.asFile().toPath shouldBe file
      new String(doc.asInputStream().readAllBytes(), UTF_8) shouldBe "id,name"
    }

  it should "open a model's file, and one whose names a URI encodes" in
    withFileSpace { space =>
      put(space, "models/4/12/weights/model.pt", "w")
      put(space, "datasets/7/3/my folder/100% a+b ü.csv", "odd")

      val model =
        DocumentFactory.openReadonlyDocument(new URI("model:///4/12/weights/model.pt"), space)
      new String(model.asInputStream().readAllBytes(), UTF_8) shouldBe "w"
      // As FileResolver writes the URI of such a name.
      val odd = VersionedFile(ResourceType.Dataset, 7, 3, "my folder/100% a+b ü.csv").uri
      new String(
        DocumentFactory.openReadonlyDocument(odd, space).asInputStream().readAllBytes(),
        UTF_8
      ) shouldBe "odd"
    }

  it should "keep the two kinds apart: a dataset's URI opens no model's file" in
    withFileSpace { space =>
      put(space, "models/7/3/a.csv", "a model's")

      val doc = DocumentFactory.openReadonlyDocument(new URI("dataset:///7/3/a.csv"), space)
      doc.getURI shouldBe space.resolve("datasets/7/3/a.csv").toUri
      intercept[FileNotFoundException](doc.asInputStream())
    }

  it should "refuse a dataset's or a model's URI that names no file of a version" in
    withFileSpace { space =>
      put(space, "datasets/7/3/a.csv", "x")
      for (
        uri <- Seq(
          // The URIs of the storage this one replaced: a repository and a commit.
          "dataset:///repo/97fd4c2a755b69b7c66d322eab40b7e5c2ad5d10/file.txt",
          "model:///model-1/97fd4c2a755b69b7c66d322eab40b7e5c2ad5d10/weights/model.pt",
          "dataset:///7/3",
          "dataset:///7/3/",
          "dataset:///7/3//a.csv",
          "dataset:///7/3/../3/a.csv",
          "dataset:///7/3/%2E%2E/3/a.csv",
          "dataset:///0/3/a.csv",
          "dataset:///7/0/a.csv",
          "dataset://host/7/3/a.csv",
          "dataset:///7/3/a.csv?x=1",
          "dataset:///7/3/a.csv#x",
          "dataset:7/3/a.csv"
        )
      ) withClue(uri) {
        intercept[IllegalArgumentException](
          DocumentFactory.openReadonlyDocument(new URI(uri), space)
        ).getMessage should include("is not the URI of a file of a dataset or of a model")
      }
    }

  it should "read the file space where file-space.root says it is, unless told another" in {
    DocumentFactory.fileSpaceRoot.toString shouldBe
      org.apache.texera.common.config.FileSpaceConfig.root
    DocumentFactory.openReadonlyDocument(new URI("dataset:///7/3/a.csv")).getURI shouldBe
      DocumentFactory.fileSpaceRoot.resolve("datasets/7/3/a.csv").toUri
  }

  it should "return a ReadonlyLocalFileDocument for the file scheme" in {
    val tempFile = Files.createTempFile("doc-factory-spec", ".txt")
    try {
      val doc = DocumentFactory.openReadonlyDocument(tempFile.toUri)
      doc shouldBe a[ReadonlyLocalFileDocument]
      doc.getURI shouldBe tempFile.toUri
    } finally {
      Files.deleteIfExists(tempFile)
    }
  }

  it should "reject an unsupported scheme with a descriptive message" in {
    val thrown = intercept[UnsupportedOperationException] {
      DocumentFactory.openReadonlyDocument(new URI("ftp://host/path"))
    }
    thrown.getMessage should include("ftp")
    thrown.getMessage should include("ReadonlyDocument")
  }

  // ---------------------------------------------------------------------------
  // openDocument / createDocument / documentExists -- unsupported schemes
  // ---------------------------------------------------------------------------

  // A dataset's or a model's file is read, never written: only openReadonlyDocument opens one.
  "openDocument" should "not open a dataset's or a model's file" in {
    for (uri <- Seq("dataset:///7/3/file.txt", "model:///4/12/weights/model.pt")) withClue(uri) {
      intercept[UnsupportedOperationException](
        DocumentFactory.openDocument(new URI(uri))
      ).getMessage should include("opening the document")
    }
  }

  it should "reject an unsupported scheme" in {
    val thrown = intercept[UnsupportedOperationException] {
      DocumentFactory.openDocument(new URI("ftp://host/path"))
    }
    thrown.getMessage should include("opening the document")
  }

  "createDocument" should "reject an unsupported scheme" in {
    val thrown = intercept[UnsupportedOperationException] {
      DocumentFactory.createDocument(
        new URI("file:///tmp/x"),
        Schema().add("v", AttributeType.INTEGER)
      )
    }
    thrown.getMessage should include("creating the document")
  }

  "documentExists" should "reject an unsupported scheme" in {
    val thrown = intercept[UnsupportedOperationException] {
      DocumentFactory.documentExists(new URI("file:///tmp/x"))
    }
    thrown.getMessage should include("checking document existence")
  }

  // ---------------------------------------------------------------------------
  // vfs scheme -- create / open / exists against a local Iceberg catalog
  // ---------------------------------------------------------------------------

  private val vfsSchema: Schema = Schema().add("v", AttributeType.INTEGER)

  private def freshResultURI(opIdPrefix: String = "op"): URI = {
    val base = VFSURIFactory.createPortBaseURI(
      WorkflowIdentity(0),
      ExecutionIdentity(0),
      GlobalPortIdentity(
        PhysicalOpIdentity(
          logicalOpId =
            OperatorIdentity(s"$opIdPrefix-${UUID.randomUUID().toString.replace("-", "")}"),
          layerName = "main"
        ),
        PortIdentity()
      )
    )
    VFSURIFactory.resultURI(base)
  }

  "createDocument" should "create an IcebergDocument for a vfs result URI" in {
    val vfsUri = freshResultURI()
    val doc = DocumentFactory.createDocument(vfsUri, vfsSchema)
    doc shouldBe an[IcebergDocument[_]]
    DocumentFactory.documentExists(vfsUri) shouldBe true
  }

  it should "make the table with the properties it is given" in {
    val vfsUri = freshResultURI()
    DocumentFactory.createDocument(vfsUri, vfsSchema, Map("texera.spec.made-with" -> "it"))
    DocumentFactory.icebergTableOf(vfsUri).map(_.properties().get("texera.spec.made-with")) shouldBe
      Some("it")
  }

  it should "create a state document for a vfs state URI" in {
    val base = VFSURIFactory.createPortBaseURI(
      WorkflowIdentity(0),
      ExecutionIdentity(0),
      GlobalPortIdentity(
        PhysicalOpIdentity(
          logicalOpId = OperatorIdentity(s"op-${UUID.randomUUID().toString.replace("-", "")}"),
          layerName = "main"
        ),
        PortIdentity()
      )
    )
    val stateUri = VFSURIFactory.stateURI(base)
    val doc = DocumentFactory.createDocument(stateUri, vfsSchema)
    doc shouldBe an[IcebergDocument[_]]
    DocumentFactory.documentExists(stateUri) shouldBe true
  }

  it should "create + find a document for a warehouse-scoped vfs URI (the /wh/ segment is stripped from the storage key)" in {
    val base = VFSURIFactory.createPortBaseURI(
      WorkflowIdentity(0),
      ExecutionIdentity(0),
      GlobalPortIdentity(
        PhysicalOpIdentity(
          logicalOpId = OperatorIdentity(s"op-${UUID.randomUUID().toString.replace("-", "")}"),
          layerName = "main"
        ),
        PortIdentity()
      ),
      warehouse = Some("wh-test")
    )
    val vfsUri = VFSURIFactory.resultURI(base)
    vfsUri.getPath should startWith("/wh/wh-test/")

    val doc = DocumentFactory.createDocument(vfsUri, vfsSchema)
    doc shouldBe an[IcebergDocument[_]]
    DocumentFactory.documentExists(vfsUri) shouldBe true
  }

  "documentExists" should "report false before creation and true after for a vfs URI" in {
    val vfsUri = freshResultURI()
    DocumentFactory.documentExists(vfsUri) shouldBe false
    DocumentFactory.createDocument(vfsUri, vfsSchema)
    DocumentFactory.documentExists(vfsUri) shouldBe true
  }

  it should "report false for the console of an execution whose namespace was never made" in {
    // An execution no suite runs, so nothing made its namespace or its console table.
    val consoleUri = VFSURIFactory.createConsoleMessagesURI(
      WorkflowIdentity(0),
      ExecutionIdentity(UUID.randomUUID().getMostSignificantBits & Long.MaxValue)
    )
    DocumentFactory.documentExists(consoleUri) shouldBe false
  }

  it should "report false for statistics no run of the execution made" in {
    val statsUri = VFSURIFactory.createRuntimeStatisticsURI(
      WorkflowIdentity(0),
      ExecutionIdentity(0)
    )
    DocumentFactory.documentExists(statsUri) shouldBe false
  }

  "openDocument" should "open a created vfs document and return its schema" in {
    val vfsUri = freshResultURI()
    DocumentFactory.createDocument(vfsUri, vfsSchema)
    val (doc, schemaOpt) = DocumentFactory.openDocument(vfsUri)
    doc shouldBe an[IcebergDocument[_]]
    schemaOpt shouldBe defined
    schemaOpt.get.getAttributes.map(_.getName) should contain("v")
  }

  // The message names the URI as given: non-ASCII kept, percent escapes not decoded.
  it should "throw a DocumentNotFoundException naming a vfs URI with no backing storage" in {
    Seq("op", "op-café", "op-caf%C3%A9%20x").foreach { prefix =>
      withClue(s"opId prefix $prefix: ") {
        val missing = freshResultURI(prefix)
        val thrown = intercept[DocumentNotFoundException] {
          DocumentFactory.openDocument(missing)
        }
        thrown.getMessage should include("No storage is found")
        thrown.getMessage should include(missing.toString)
        // Callers that catch the type it has always been still match.
        thrown shouldBe an[IllegalArgumentException]
      }
    }
  }

  // ---------------------------------------------------------------------------
  // an execution's own tables
  // ---------------------------------------------------------------------------

  "createDocument" should
    "keep an execution's log in its namespace, named after it, in a warehouse or not" in {
    val logTable = TableIdentifier.of("execution-345", "wid_12_eid_345_executionlog")
    Seq(None, Some("wh-test")).foreach { warehouse =>
      val logUri =
        VFSURIFactory.createExecutionLogURI(WorkflowIdentity(12), ExecutionIdentity(345), warehouse)
      val catalog = IcebergCatalogInstance.getInstance(warehouse)
      if (catalog.tableExists(logTable)) catalog.dropTable(logTable)

      DocumentFactory.createDocument(logUri, ResultSchema.executionLogSchema)

      withClue(s"$logUri: ") {
        catalog.tableExists(logTable) shouldBe true
        DocumentFactory.documentExists(logUri) shouldBe true
      }
    }
  }

  "icebergTableOf" should "load the table a vfs URI names" in {
    val logUri = VFSURIFactory.createExecutionLogURI(WorkflowIdentity(13), ExecutionIdentity(346))
    DocumentFactory.createDocument(logUri, ResultSchema.executionLogSchema)

    val table = DocumentFactory.icebergTableOf(logUri)
    table shouldBe defined
    table.get.name() should endWith("execution-346.wid_13_eid_346_executionlog")
    IcebergUtil.fromIcebergSchema(table.get.schema()) shouldBe ResultSchema.executionLogSchema
  }

  it should "find every table of an execution in its namespace, and another's in its own" in {
    def tablesOf(eid: Long): Seq[URI] = {
      val base = VFSURIFactory.createPortBaseURI(
        WorkflowIdentity(16),
        ExecutionIdentity(eid),
        GlobalPortIdentity(PhysicalOpIdentity(OperatorIdentity("scan"), "main"), PortIdentity())
      )
      Seq(
        VFSURIFactory.resultURI(base),
        VFSURIFactory.stateURI(base),
        VFSURIFactory.createConsoleMessagesURI(WorkflowIdentity(16), ExecutionIdentity(eid)),
        VFSURIFactory.createRuntimeStatisticsURI(WorkflowIdentity(16), ExecutionIdentity(eid)),
        VFSURIFactory.createExecutionLogURI(WorkflowIdentity(16), ExecutionIdentity(eid))
      )
    }
    for (eid <- Seq(349L, 350L); uri <- tablesOf(eid)) {
      DocumentFactory.createDocument(uri, vfsSchema)
      withClue(s"$uri: ") {
        DocumentFactory.icebergTableOf(uri).get.name() should endWith(
          s"execution-$eid.${uri.getPath.stripPrefix("/").replace('/', '_')}"
        )
      }
    }
  }

  it should "find nothing where there is no table" in {
    DocumentFactory.icebergTableOf(freshResultURI()) shouldBe None
    DocumentFactory.icebergTableOf(
      VFSURIFactory.createExecutionLogURI(WorkflowIdentity(14), ExecutionIdentity(347))
    ) shouldBe None
  }

  it should "reject an unsupported scheme" in {
    val thrown = intercept[UnsupportedOperationException] {
      DocumentFactory.icebergTableOf(new URI("file:///tmp/x"))
    }
    thrown.getMessage should include("loading the table")
  }

  "dropTable" should "drop the table a vfs URI names, and say whether there was one" in {
    val logUri = VFSURIFactory.createExecutionLogURI(WorkflowIdentity(15), ExecutionIdentity(348))
    DocumentFactory.createDocument(logUri, ResultSchema.executionLogSchema)

    DocumentFactory.dropTable(logUri) shouldBe true
    DocumentFactory.documentExists(logUri) shouldBe false
    DocumentFactory.icebergTableOf(logUri) shouldBe None
    DocumentFactory.dropTable(logUri) shouldBe false
  }

  it should "reject an unsupported scheme" in {
    val thrown = intercept[UnsupportedOperationException] {
      DocumentFactory.dropTable(new URI("file:///tmp/x"))
    }
    thrown.getMessage should include("dropping the table")
  }

  "askedAs" should "ask for a saved result another execution reads as that execution, and for every other table as the execution it is of" in {
    val port =
      GlobalPortIdentity(PhysicalOpIdentity(OperatorIdentity("scan"), "main"), PortIdentity())
    // Executions no other spec of this JVM names.
    val (wid, writer, reader) = (WorkflowIdentity(15), ExecutionIdentity(770001), 770002L)
    Seq(None, Some("user-7-1")).foreach { warehouse =>
      val base = VFSURIFactory.createPortBaseURI(wid, writer, port, warehouse)
      val (result, state) = (VFSURIFactory.resultURI(base), VFSURIFactory.stateURI(base))
      val record = Seq(
        VFSURIFactory.createExecutionLogURI(wid, writer, warehouse),
        VFSURIFactory.createRuntimeStatisticsURI(wid, writer, warehouse),
        VFSURIFactory.createConsoleMessagesURI(wid, writer, warehouse)
      )
      withClue(s"in warehouse $warehouse: ") {
        // Read by nobody: each table is asked for as the execution that made it.
        (Seq(result, state) ++ record).map(DocumentFactory.askedAs).distinct shouldBe
          Seq(writer.id)

        CatalogIdentity.readAs(writer.id, reader)
        try {
          // The result and the state of its port, which the reader may read.
          Seq(result, state).map(DocumentFactory.askedAs) shouldBe Seq(reader, reader)
          // Its record, which it may still be writing, is asked for as itself.
          record.map(DocumentFactory.askedAs).distinct shouldBe Seq(writer.id)
          // And what the reader makes itself, as the reader.
          DocumentFactory.askedAs(
            VFSURIFactory.resultURI(
              VFSURIFactory.createPortBaseURI(wid, ExecutionIdentity(reader), port, warehouse)
            )
          ) shouldBe reader
        } finally CatalogIdentity.readAs(writer.id, writer.id)
      }
    }
  }
}
