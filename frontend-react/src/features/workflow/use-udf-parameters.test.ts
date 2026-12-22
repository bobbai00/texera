/**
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

import { renderHook } from "@testing-library/react";
import { describe, expect, it } from "vitest";
import { codeProperty } from "@/lib/workflow/code";
import { WorkflowDocument, writeContent } from "@/lib/workflow/document";
import { udfParametersProperty } from "@/lib/workflow/resources";
import { operation, workflowContent } from "@/testing/workflow";
import { useUdfParameters } from "./use-udf-parameters";

/** The code of a UDF that declares one parameter, an integer called count. */
const code = `from pytexera import *

class ProcessTupleOperator(UDFOperatorV2):
    @overrides
    def open(self) -> None:
        self.count = self.UiParameter("count", AttributeType.INT).value

    @overrides
    def process_tuple(self, tuple_: Tuple, port: int) -> Iterator[Optional[TupleLike]]:
        yield tuple_
`;

const count = { attribute: { attributeName: "count", attributeType: "integer" }, value: "7" };

/** A document that holds one UDF of that code, which keeps these as its parameters. */
function documentKeeping(parameters: unknown) {
  const document = new WorkflowDocument();
  const udf = operation("PythonUDFV2", "udf", { [codeProperty]: code, [udfParametersProperty]: parameters });
  writeContent(document.doc, workflowContent([udf]));
  return document;
}

const parametersOf = (document: WorkflowDocument) => document.content().operations[0].settings[udfParametersProperty];

describe("useUdfParameters", () => {
  it("keeps the parameters the code declares, with the values they had, in place of what is kept that is none", () => {
    const document = documentKeeping([{ value: "3" }, "count", count]);

    const { result } = renderHook(() => useUdfParameters(document, "udf"));

    expect(result.current).toBeUndefined();
    expect(parametersOf(document)).toEqual([count]);
  });

  it("changes nothing where what is kept is what the code declares", () => {
    const document = documentKeeping([count]);
    const before = document.content();

    renderHook(() => useUdfParameters(document, "udf"));

    expect(document.content()).toBe(before);
  });
});
