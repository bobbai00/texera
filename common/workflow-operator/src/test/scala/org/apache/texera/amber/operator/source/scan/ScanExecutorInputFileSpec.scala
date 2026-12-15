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

package org.apache.texera.amber.operator.source.scan

import org.apache.arrow.memory.RootAllocator
import org.apache.arrow.vector.VectorSchemaRoot
import org.apache.arrow.vector.ipc.ArrowFileWriter
import org.apache.texera.amber.core.executor.{
  ExecFactory,
  ExecutorInputs,
  InputFile,
  OpExecWithClassName,
  OperatorInputs,
  SourceOperatorExecutor
}
import org.apache.texera.amber.core.tuple.{Attribute, AttributeType, Schema, Tuple}
import org.apache.texera.amber.core.virtualidentity.{ExecutionIdentity, WorkflowIdentity}
import org.apache.texera.amber.operator.source.scan.arrow.ArrowSourceOpDesc
import org.apache.texera.amber.operator.source.scan.csv.{
  CSVScanSourceOpDesc,
  ParallelCSVScanSourceOpDesc
}
import org.apache.texera.amber.operator.source.scan.csvOld.CSVOldScanSourceOpDesc
import org.apache.texera.amber.operator.source.scan.file.FileScanSourceOpDesc
import org.apache.texera.amber.operator.source.scan.json.JSONLScanSourceOpDesc
import org.apache.texera.amber.util.ArrowUtils
import org.apache.texera.dao.{MockTexeraDB, SqlServer, StatementRecorder}
import org.jooq.ConnectionProvider
import org.jooq.impl.DSL
import org.scalatest.BeforeAndAfterAll
import org.scalatest.flatspec.AnyFlatSpec
import org.scalatest.matchers.should.Matchers

import java.io.{FileOutputStream, IOException}
import java.nio.channels.Channels
import java.nio.charset.StandardCharsets
import java.nio.file.{Files, Path}
import java.sql.{Connection, SQLException}
import java.time.Duration
import scala.jdk.StreamConverters._

/**
  * Every scan source's executor reads its file in its computing unit's folder of the file
  * space, at the place its plan gives the file, and nowhere else: what lets a computing unit
  * run a plan with no service to ask for a file.
  *
  * Each scan here is of a dataset's file, named as a user's resolver names one
  * (`dataset:///<id>/<version>/<file>`). The file is in a folder that stands for the unit's, at
  * its place, as a unit that was given it has it; the executor is the one a worker builds, from
  * the executor a plan's operator carries and what the plan says the operator reads.
  */
class ScanExecutorInputFileSpec
    extends AnyFlatSpec
    with Matchers
    with BeforeAndAfterAll
    with MockTexeraDB {

  /**
    * A scan of one kind.
    *
    * @param newDescriptor its descriptor, set up but for its file
    * @param file          the local file whose bytes are the dataset file's
    * @param rows          what it reads from the file
    */
  private case class Scan(
      newDescriptor: () => ScanSourceOpDesc,
      file: Path,
      rows: List[List[Any]]
  ) {
    val fileName = s"dataset:///12/3/${file.getFileName}"

    /** The file's place in the file space, as a plan made to run carries it. */
    val place = s"datasets/12/3/${file.getFileName}"

    /** The scan's descriptor, of the dataset's file. */
    def descriptor: ScanSourceOpDesc = {
      val descriptor = newDescriptor()
      descriptor.fileName = Some(fileName)
      descriptor
    }

    /**
      * What a plan made to run gives the scan's executor on the unit, with `files` as the files
      * it names and their places: for a CSV scan, the column limit too.
      */
    def inputs(files: (String, String)*): ExecutorInputs =
      new ExecutorInputs(
        OperatorInputs(
          files = files.map { case (name, place) => InputFile(name, place) },
          csvParserMaxColumns = Option.when(newDescriptor().isInstanceOf[CSVScanSourceOpDesc])(
            CSVScanSourceOpDesc.DefaultMaxColumns
          )
        ),
        Some(unitFolder),
        // A file that is not there when it is opened will not come.
        Duration.ZERO
      )
  }

  private var recorder: StatementRecorder = _
  // What stands for the unit's folder of the file space, and the version's folder in it.
  private var unitFolder: Path = _
  private var directory: Path = _
  private var scans: Seq[Scan] = _

  private def written(fileName: String, content: String): Path =
    Files.write(directory.resolve(fileName), content.getBytes(StandardCharsets.UTF_8))

  private def arrowFile(fileName: String, values: String*): Path = {
    val schema = Schema(List(new Attribute("name", AttributeType.STRING)))
    val file = directory.resolve(fileName)
    val allocator = new RootAllocator()
    val root = VectorSchemaRoot.create(ArrowUtils.fromTexeraSchema(schema), allocator)
    val out = new FileOutputStream(file.toFile)
    val writer = new ArrowFileWriter(root, null, Channels.newChannel(out))
    try {
      writer.start()
      root.allocateNew()
      values.zipWithIndex.foreach {
        case (value, row) =>
          ArrowUtils.setTexeraTuple(
            Tuple.builder(schema).addSequentially(Array[Any](value)).build(),
            row,
            root
          )
      }
      root.setRowCount(values.size)
      writer.writeBatch()
      writer.end()
    } finally {
      writer.close()
      root.close()
      allocator.close()
      out.close()
    }
    file
  }

  override protected def beforeAll(): Unit = {
    initializeDBAndReplaceDSLContext()
    recorder = StatementRecorder.installOn(getDSLContext)
    unitFolder = Files.createTempDirectory("scan-executor-input-file-spec")
    directory = Files.createDirectories(unitFolder.resolve("datasets/12/3"))

    val people = List(List(1, "Ada"), List(2, "Grace"))
    scans = Seq(
      Scan(
        () => {
          val descriptor = new CSVScanSourceOpDesc
          descriptor.customDelimiter = Some(",")
          descriptor
        },
        written("people.csv", "id,name\n1,Ada\n2,Grace\n"),
        people
      ),
      Scan(
        () => {
          val descriptor = new ParallelCSVScanSourceOpDesc
          descriptor.customDelimiter = Some(",")
          descriptor
        },
        written("people-parallel.csv", "id,name\n1,Ada\n2,Grace\n"),
        people
      ),
      Scan(
        () => new CSVOldScanSourceOpDesc,
        written("people-old.csv", "id,name\n1,Ada\n2,Grace\n"),
        people
      ),
      Scan(
        () => new JSONLScanSourceOpDesc,
        written("people.jsonl", """{"id":1,"name":"Ada"}""" + "\n" + """{"id":2,"name":"Grace"}"""),
        people
      ),
      Scan(
        () => new ArrowSourceOpDesc,
        arrowFile("people.arrow", "Ada", "Grace"),
        List(List("Ada"), List("Grace"))
      ),
      Scan(
        () => new FileScanSourceOpDesc,
        written("people.txt", "Ada\nGrace"),
        List(List("Ada"), List("Grace"))
      )
    )
  }

  override protected def afterAll(): Unit = {
    Files.walk(unitFolder).toScala(Seq).reverse.foreach(Files.deleteIfExists)
    closeConnectionPool()
  }

  /**
    * The executor a worker builds for `descriptor`, from what its plan's operator carries and
    * the `inputs` the plan gives the operator.
    */
  private def executorOf(
      descriptor: ScanSourceOpDesc,
      inputs: ExecutorInputs
  ): SourceOperatorExecutor =
    descriptor.getPhysicalOp(WorkflowIdentity(1), ExecutionIdentity(1)).opExecInitInfo match {
      case OpExecWithClassName(className, descString) =>
        ExecFactory
          .newExecFromJavaClassName(className, descString, inputs = inputs)
          .asInstanceOf[SourceOperatorExecutor]
      case other =>
        fail(s"${descriptor.getClass.getSimpleName} runs no executor of a class: $other")
    }

  /**
    * The rows the executor of `descriptor` reads when given `inputs`, from when it is built to
    * when it is closed.
    */
  private def rowsOf(descriptor: ScanSourceOpDesc, inputs: ExecutorInputs): List[List[Any]] = {
    val executor = executorOf(descriptor, inputs)
    executor.open()
    try executor.produceTuple().map(_.getFields.toList).toList
    finally executor.close()
  }

  /**
    * Runs `body` with the production code pointed at a database it cannot reach, and returns the
    * statements it tried to send meanwhile: one whose failure the code swallows counts too.
    */
  private def whileDatabaseUnreachable(body: => Unit): Seq[StatementRecorder.Statement] = {
    val unreachable = getDSLContext
      .configuration()
      .derive(new ConnectionProvider {
        override def acquire(): Connection = throw new SQLException("database unavailable")
        override def release(connection: Connection): Unit = ()
      })
    SqlServer.getInstance().replaceDSLContext(DSL.using(unreachable))
    try recorder.record(body)
    finally SqlServer.getInstance().replaceDSLContext(getDSLContext)
  }

  "A scan source's executor" should
    "read its file at the place its plan gives it, in its unit's folder, with the database out of reach" in {
    scans.foreach { scan =>
      withClue(s"${scan.newDescriptor().getClass.getSimpleName}: ") {
        val statements = whileDatabaseUnreachable {
          rowsOf(scan.descriptor, scan.inputs(scan.fileName -> scan.place)) shouldBe scan.rows
        }

        statements shouldBe empty
      }
    }
  }

  it should "read the file as it is now: nothing of it is copied or kept" in {
    val scan = scans.head
    val before = Files.readAllBytes(scan.file)
    try {
      rowsOf(scan.descriptor, scan.inputs(scan.fileName -> scan.place)) shouldBe scan.rows
      Files.write(scan.file, "id,name\n3,Edsger\n".getBytes(StandardCharsets.UTF_8))

      rowsOf(scan.descriptor, scan.inputs(scan.fileName -> scan.place)) shouldBe
        List(List(3, "Edsger"))
    } finally Files.write(scan.file, before)
  }

  it should "refuse a file its plan does not give it, wherever the file is" in {
    scans.foreach { scan =>
      withClue(s"${scan.newDescriptor().getClass.getSimpleName}: ") {
        def refused(descriptor: ScanSourceOpDesc, inputs: ExecutorInputs): String =
          intercept[IllegalStateException](rowsOf(descriptor, inputs)).getMessage

        refused(scan.descriptor, scan.inputs()) shouldBe
          s"The operator's plan gives it no file ${scan.fileName}: the plan was not made to run."
        // The file under another name is none to this one.
        refused(
          scan.descriptor,
          scan.inputs("dataset:///12/4/other" -> scan.place)
        ) shouldBe
          s"The operator's plan gives it no file ${scan.fileName}: the plan was not made to run."
        // Nor is a file on the executor's own disk read without the plan giving it.
        val local = scan.newDescriptor()
        local.setResolvedFileName(scan.file.toUri)
        refused(local, scan.inputs()) shouldBe
          s"The operator's plan gives it no file ${scan.file.toUri.toASCIIString}: the plan " +
            "was not made to run."
      }
    }
  }

  it should "fail, saying its unit was not given the file, when the file is not in the unit's folder" in {
    scans.foreach { scan =>
      withClue(s"${scan.newDescriptor().getClass.getSimpleName}: ") {
        // A file of another version, which this unit was not given.
        val place = s"datasets/12/4/${scan.file.getFileName}"

        val thrown = intercept[IOException] {
          rowsOf(scan.descriptor, scan.inputs(scan.fileName -> place))
        }

        thrown.getMessage shouldBe
          s"${scan.fileName} is not in this computing unit's folder of the file space " +
            s"($place): the unit was not given it, or what gave it was taken back. Run the " +
            "workflow again."
      }
    }
  }

  it should "fail on its next read of the file when the file is taken from its unit while it runs" in {
    // Built while the file is there, when it reads the file for its schema; opened once the
    // file is gone, when it reads the file again for its rows.
    val scan = scans.head
    val executor = executorOf(scan.descriptor, scan.inputs(scan.fileName -> scan.place))
    val kept = Files.move(scan.file, scan.file.resolveSibling("taken-back"))
    try intercept[IOException](executor.open())
    finally {
      Files.move(kept, scan.file)
      executor.close()
    }
  }

  it should "refuse a place that is not a file's in the file space, before it reads anything" in {
    scans.foreach { scan =>
      withClue(s"${scan.newDescriptor().getClass.getSimpleName}: ") {
        Seq(
          // The file itself, by its path on the disk and through a way out of the folder.
          scan.file.toString,
          s"datasets/12/3/../3/${scan.file.getFileName}",
          // What a plan held before: the object that kept a file, and a link to it.
          "s3://texera-dataset/dataset-12/data/gdm5",
          "http://169.254.169.254/latest/meta-data/"
        ).foreach { place =>
          val thrown = intercept[IllegalArgumentException] {
            executorOf(scan.descriptor, scan.inputs(scan.fileName -> place))
          }

          thrown.getMessage shouldBe
            s"Refusing to read ${scan.fileName}: '$place' is not the place of a file of a " +
              "dataset or of a model in the file space."
        }
      }
    }
  }
}
