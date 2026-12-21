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

import { screen, within } from "@testing-library/react";
import { describe, expect, it, vi } from "vitest";
import type { PortToRead } from "@/lib/resource-graph/edit";
import { admin, reader } from "@/testing/fixtures";
import { db } from "@/testing/mock-api";
import { addDataset } from "@/testing/mock-api/dataset";
import { renderWithProviders } from "@/testing/render";
import { signedInUserFor } from "@/testing/sign-in";
import { version } from "@/testing/workflow";
import { ReadInto, type ReadIntoProps } from "./read-into";

const left: PortToRead = { port: "input-0", label: "left", file: false };
const right: PortToRead = { port: "input-1", label: "right", file: false };
const fileSetting: PortToRead = { port: "setting:fileName", label: "File", file: true };

/** The dialog that asks how a line drawn to an operation reads, as the admin sees it. */
function renderReadInto(props: Pick<ReadIntoProps, "ports"> & Partial<ReadIntoProps>) {
  const onRead = vi.fn<ReadIntoProps["onRead"]>();
  const onClose = vi.fn<ReadIntoProps["onClose"]>();
  const rendered = renderWithProviders(
    <ReadInto
      what="the result of CSV File Scan"
      operation="Hash Join"
      onRead={onRead}
      onClose={onClose}
      {...props}
    />,
    { signedIn: signedInUserFor(admin) }
  );
  return { ...rendered, onRead, onClose };
}

describe("ReadInto", () => {
  it("asks which input reads what is read, where several can, and reads into the one chosen", async () => {
    const { user, onRead } = renderReadInto({ ports: [left, right] });

    const dialog = screen.getByRole("dialog", { name: "Hash Join reads the result of CSV File Scan" });
    expect(dialog).toHaveAccessibleDescription("Into which of its inputs or settings?");
    const read = within(dialog).getByRole("button", { name: "Read" });
    expect(read).toBeDisabled();

    const into = within(dialog).getByRole("list", { name: "Into" });
    await user.click(within(into).getByRole("button", { name: "right" }));
    expect(within(into).getByRole("button", { name: "right" })).toHaveAttribute("aria-pressed", "true");
    expect(within(into).getByRole("button", { name: "left" })).toHaveAttribute("aria-pressed", "false");

    await user.click(read);
    expect(onRead).toHaveBeenCalledExactlyOnceWith("input-1", undefined);
  });

  it("names the one input or setting that can read it, and reads into it when Read is pressed", async () => {
    const { user, onRead } = renderReadInto({
      what: "this version",
      operation: "Python UDF",
      ports: [{ port: "parameter:atlas", label: "atlas", file: false }],
      version: version("atlas", 9, 1),
    });

    const dialog = screen.getByRole("dialog", { name: "Python UDF reads this version" });
    expect(dialog).toHaveAccessibleDescription("Into atlas.");
    expect(within(dialog).queryByRole("list", { name: "Into" })).not.toBeInTheDocument();
    // A parameter takes the whole version: there is no file to choose.
    expect(within(dialog).queryByRole("region", { name: "File" })).not.toBeInTheDocument();

    await user.click(within(dialog).getByRole("button", { name: "Read" }));
    expect(onRead).toHaveBeenCalledExactlyOnceWith("parameter:atlas", undefined);
  });

  it("chooses the first file of a version to begin with, and reads the file chosen, by its path in the version", async () => {
    const { did } = addDataset(db, {
      name: "penguins",
      versions: [{ name: "v1", files: { "adelie.csv": "species\n", "biscoe.csv": "species\n" } }],
    });
    const { user, onRead } = renderReadInto({
      what: "this version",
      operation: "CSV File Scan",
      ports: [fileSetting],
      version: version("penguins", did, 1),
    });

    const dialog = screen.getByRole("dialog", { name: "CSV File Scan reads this version" });
    expect(dialog).toHaveAccessibleDescription("Into File.");
    const files = within(dialog).getByRole("region", { name: "File" });
    expect(await within(files).findByRole("button", { name: "adelie.csv" })).toHaveAttribute("aria-current", "true");
    expect(within(dialog).getByRole("button", { name: "Read" })).toBeEnabled();

    await user.click(within(files).getByRole("button", { name: "biscoe.csv" }));
    expect(within(files).getByRole("button", { name: "biscoe.csv" })).toHaveAttribute("aria-current", "true");
    await user.click(within(dialog).getByRole("button", { name: "Read" }));
    expect(onRead).toHaveBeenCalledExactlyOnceWith("setting:fileName", "biscoe.csv");
  });

  it("chooses no file of a version the reader may not read, and reads nothing", async () => {
    const { did } = addDataset(db, {
      name: "private penguins",
      ownerUid: reader.uid,
      versions: [{ name: "v1", files: { "adelie.csv": "species\n" } }],
    });
    renderReadInto({
      what: "this version",
      operation: "CSV File Scan",
      ports: [fileSetting],
      version: version("penguins", did, 1),
    });

    const files = screen.getByRole("region", { name: "File" });
    expect(await within(files).findByRole("alert")).toBeVisible();
    expect(within(files).queryByRole("button", { name: "adelie.csv" })).not.toBeInTheDocument();
    expect(screen.getByRole("button", { name: "Read" })).toBeDisabled();
  });

  it("says so of a version that holds no file", async () => {
    const { did } = addDataset(db, { name: "empty", versions: [{ name: "v1", files: {} }] });
    renderReadInto({
      what: "this version",
      operation: "CSV File Scan",
      ports: [fileSetting],
      version: version("empty", did, 1),
    });

    expect(await screen.findByText("No files")).toBeVisible();
    expect(screen.getByRole("button", { name: "Read" })).toBeDisabled();
  });

  it("closes without reading when it is cancelled, by its button or by Escape", async () => {
    const { user, onRead, onClose } = renderReadInto({ ports: [left, right] });

    await user.click(screen.getByRole("button", { name: "Cancel" }));
    expect(onClose).toHaveBeenCalledTimes(1);

    await user.keyboard("{Escape}");
    expect(onClose).toHaveBeenCalledTimes(2);
    expect(onRead).not.toHaveBeenCalled();
  });
});
