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

// The generated client of the Texera API (gen/) names `BodyInit`, a type of the fetch API that this
// service's TypeScript setup does not have: its `lib` leaves out the DOM, and Bun's types call the
// same type `Bun.BodyInit`. This gives it the name the client uses. Once "DOM" is among the `lib`
// of tsconfig.json, which declares the name itself, this file goes.
type BodyInit = Bun.BodyInit;
