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

import { useQuery } from "@tanstack/react-query";
import { useState } from "react";
import { ErrorAlert } from "@/components/feedback/error-alert";
import type { ComputingUnit } from "@/components/resource/api";
import { Button } from "@/components/ui/button";
import { Popover, PopoverContent, PopoverHeader, PopoverTitle, PopoverTrigger } from "@/components/ui/popover";
import { Skeleton } from "@/components/ui/skeleton";
import { Table, TableBody, TableCell, TableHead, TableHeader, TableRow } from "@/components/ui/table";
import { unitNodesQuery } from "../api";

/**
 * How many nodes a unit of the cluster with worker nodes has, beside its other details; opened, what each node has
 * and where its pod stands. A unit of one node says nothing.
 */
export function UnitNodes({ unit }: { unit: ComputingUnit }) {
  const [open, setOpen] = useState(false);
  if (!unit.workerNodes) return null;
  const nodes = unit.workerNodes + 1;
  return (
    <Popover
      open={open}
      onOpenChange={setOpen}>
      <PopoverTrigger asChild>
        <Button
          variant="link"
          size="sm"
          className="h-auto p-0 text-muted-foreground">
          {nodes} nodes
        </Button>
      </PopoverTrigger>
      <PopoverContent
        align="start"
        className="w-96">
        <PopoverHeader>
          <PopoverTitle>Nodes of {unit.name}</PopoverTitle>
        </PopoverHeader>
        {open && <NodeTable cuid={unit.id} />}
      </PopoverContent>
    </Popover>
  );
}

function NodeTable({ cuid }: { cuid: number }) {
  const { data: nodes, error } = useQuery(unitNodesQuery(cuid));
  if (error) return <ErrorAlert error={error} />;
  if (!nodes) return <Skeleton className="h-16 w-full" />;
  // Worker nodes are counted from 1, in the order the service lists them.
  let workers = 0;
  const rows = nodes.map(node => ({ node, name: node.role === "main" ? "Main" : `Worker ${++workers}` }));
  return (
    <Table aria-label="Nodes">
      <TableHeader>
        <TableRow>
          <TableHead>Node</TableHead>
          <TableHead>Has</TableHead>
          <TableHead>Pod</TableHead>
        </TableRow>
      </TableHeader>
      <TableBody>
        {rows.map(({ node, name }) => (
          <TableRow key={node.id}>
            <TableCell>{name}</TableCell>
            <TableCell>
              {node.cpu} CPU · {node.memory}
              {node.gpu > 0 && ` · ${node.gpu} GPU`}
            </TableCell>
            <TableCell>{node.phase}</TableCell>
          </TableRow>
        ))}
      </TableBody>
    </Table>
  );
}
