// Licensed to the Apache Software Foundation (ASF) under one
// or more contributor license agreements.  See the NOTICE file
// distributed with this work for additional information
// regarding copyright ownership.  The ASF licenses this file
// to you under the Apache License, Version 2.0 (the
// "License"); you may not use this file except in compliance
// with the License.  You may obtain a copy of the License at
//
//   http://www.apache.org/licenses/LICENSE-2.0
//
// Unless required by applicable law or agreed to in writing,
// software distributed under the License is distributed on an
// "AS IS" BASIS, WITHOUT WARRANTIES OR CONDITIONS OF ANY
// KIND, either express or implied.  See the License for the
// specific language governing permissions and limitations
// under the License.

// What every part of the Texera API shares: the ids, and how an answer and a failure are told.
import "@typespec/http";

using Http;

namespace Texera;

@doc("The id of a resource. One sequence numbers the resources of every kind, so a rid names one resource whatever its kind.")
scalar Rid extends int32;

@doc("The id of a user.")
scalar Uid extends int32;

@doc("The number of a version within its resource, starting at 1.")
scalar Vno extends int32;

// A 200 response carrying T: what a page is wrapped in where it is one side of a union with Error.
model Ok<T> {
  @statusCode statusCode: 200;
  @body body: T;
}

@doc("What a request that failed is answered with, whatever its status.")
@error
model Error {
  @doc("A short, stable word for what went wrong, for code to read, such as `not_found`.")
  code: string;

  @doc("What went wrong, for a person to read.")
  message: string;
}
