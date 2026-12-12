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

import { useInfiniteQuery } from "@tanstack/react-query";
import { useCallback, useMemo } from "react";
import { resourceListQuery } from "@/components/resource/api";
import type { OperatorSchema } from "@/lib/workflow/operator-schema";
import { builtinName } from "./api";

/**
 * Why an operator type cannot be added to a workflow, for a type that needs an environment that comes with Texera and
 * this Texera does not have, as an administrator may remove one: the words compiling the workflow says it in. Nothing
 * of any type while the environments are not listed, as they cannot be when the catalog is out of reach: compiling the
 * workflow still says it then.
 */
export function useMissingEnvironments(): (type: OperatorSchema) => string | undefined {
  const { data } = useInfiniteQuery(resourceListQuery({ kind: "environment" }));
  const builtins = useMemo(
    () =>
      data && new Set(data.pages.flatMap(page => page.resources).flatMap(environment => environment.builtinKey ?? [])),
    [data]
  );
  return useCallback(
    ({ additionalMetadata: { requiredEnvironment } }: OperatorSchema) =>
      builtins && requiredEnvironment && !builtins.has(requiredEnvironment)
        ? `This operator needs the ${builtinName(requiredEnvironment)} environment, which this Texera does not have: ` +
          "an administrator removed it."
        : undefined,
    [builtins]
  );
}
