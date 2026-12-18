#!/usr/bin/env python3
# Licensed to the Apache Software Foundation (ASF) under one
# or more contributor license agreements.  See the NOTICE file
# distributed with this work for additional information
# regarding copyright ownership.  The ASF licenses this file
# to you under the Apache License, Version 2.0 (the
# "License"); you may not use this file except in compliance
# with the License.  You may obtain a copy of the License at
#
#   http://www.apache.org/licenses/LICENSE-2.0
#
# Unless required by applicable law or agreed to in writing,
# software distributed under the License is distributed on an
# "AS IS" BASIS, WITHOUT WARRANTIES OR CONDITIONS OF ANY
# KIND, either express or implied.  See the License for the
# specific language governing permissions and limitations
# under the License.

"""Turns the raw results into medians: Part 1's samples-*.csv and Part 2's runs.jsonl.

    summarize.py <results folder>

writes <results folder>/summary.md, every measure with its median, count and range, and
<results folder>/doc-tables.md, the benchmark document's tables, and prints both.
"""

import csv
import glob
import json
import os
import statistics
import sys
from collections import defaultdict

FIELDS = ["phase", "round", "storage", "workload", "operation", "unit", "value"]


def fmt(value, digits=3):
    """About `digits` significant digits; whole numbers with thousands separated."""
    if value is None:
        return "–"
    if abs(value) >= 10**digits:
        return f"{value:,.0f}"
    return f"{value:.{digits}g}"


def median(values):
    return statistics.median(values) if values else None


def spread(values):
    if not values:
        return ""
    if len(values) == 1:
        return fmt(values[0])
    return f"{fmt(median(values))} (n={len(values)}, {fmt(min(values))}–{fmt(max(values))})"


# --------------------------------------------------------------------------------------------
# Part 1
# --------------------------------------------------------------------------------------------


def read_samples(folder):
    """Every sample of Part 1. An operation's name may hold a comma: early runs wrote it
    unquoted, so the fields around it are counted from both ends."""
    samples = []
    for path in sorted(glob.glob(os.path.join(folder, "samples-*.csv"))):
        with open(path) as f:
            rows = list(csv.reader(f))
        for row in rows[1:]:
            if len(row) > len(FIELDS):
                row = row[:4] + [",".join(row[4:-2])] + row[-2:]
            sample = dict(zip(FIELDS, row))
            sample["value"] = float(sample["value"])
            samples.append(sample)
    return samples


class Part1:
    def __init__(self, samples):
        self.values = defaultdict(list)
        for s in samples:
            self.values[(s["storage"], s["workload"], s["operation"])].append(
                s["value"]
            )

    def get(self, storage, workload, operation, scale=1.0):
        m = median(self.values.get((storage, workload, operation), []))
        return None if m is None else m * scale

    def both(self, workload, operation, scale=1.0):
        return [fmt(self.get(s, workload, operation, scale)) for s in ("lakefs", "s3")]


def raw_part1(samples):
    values, order = defaultdict(list), []
    for s in samples:
        key = (s["phase"], s["workload"], s["operation"], s["unit"])
        if key not in order:
            order.append(key)
        values[key + (s["storage"],)].append(s["value"])
    lines = [
        "## Part 1: medians",
        "",
        "| Phase | Workload | Operation | Unit | LakeFS 1.80 | Our layer on S3 | LakeFS ÷ S3 |",
        "|---|---|---|---|---|---|---|",
    ]
    for key in order:
        lakefs, s3 = values.get(key + ("lakefs",), []), values.get(key + ("s3",), [])
        ratio = ""
        if lakefs and s3 and median(s3):
            ratio = f"{median(lakefs) / median(s3):.2f}"
        lines.append(
            f"| {' | '.join(key)} | {spread(lakefs)} | {spread(s3)} | {ratio} |"
        )
    return lines


def doc_part1(samples):
    p = Part1(samples)
    ms = 1e-3  # milliseconds to seconds
    rows = []

    def row(measure, workload, cells):
        rows.append(f"| {measure} | {workload} | {cells[0]} | {cells[1]} |")

    def per_storage(cell):
        return [cell(storage) for storage in ("lakefs", "s3")]

    row(
        "Upload a version, s",
        "many small files: the Default environment, 13,345 files",
        p.both("environment", "upload a version", ms),
    )
    row(
        "Upload a version, s",
        "one large model file, 2 GiB",
        p.both("model", "upload a version", ms),
    )
    row(
        "Commit, ms",
        "each of the two versions above",
        per_storage(
            lambda st: f"{fmt(p.get(st, 'environment', 'commit'))} · "
            f"{fmt(p.get(st, 'model', 'commit'))}"
        ),
    )

    def changed(st):
        upload = p.get(st, "environment", "upload one changed file")
        commit = p.get(st, "environment", "commit one changed file")
        added = p.get(
            st, "environment", "bytes added to the bucket by one changed file", 1e-6
        )
        if upload is None or commit is None:
            return "–"
        return f"{fmt(upload + commit)} ms, {fmt(added)} MB"

    row(
        "New version with one file changed, ms and bytes added",
        "one file of the 13,345",
        per_storage(changed),
    )
    row(
        "List a whole version, ms",
        "13,345 entries; first read, then again",
        per_storage(
            lambda st: f"{fmt(p.get(st, 'environment', 'list a whole version (first read)'))} · "
            f"{fmt(p.get(st, 'environment', 'list a whole version (again)'))}"
        ),
    )
    row(
        "Read one file: first byte, ms",
        "a small file and the large file, by pre-signed link",
        per_storage(
            lambda st: f"{fmt(p.get(st, 'environment', 'first byte of a small file, presigned link'))}"
            f" · {fmt(p.get(st, 'model', 'first byte of the large file, presigned link'))}"
        ),
    )
    row(
        "Read one file: MB/s",
        "the large file, by pre-signed link",
        p.both("model", "read the large file, one client, presigned link"),
    )

    def many(st, workload, what):
        rates = [
            fmt(p.get(st, workload, f"{clients} clients read {what}, presigned link"))
            for clients in (1, 10, 50)
        ]
        errors = sum(
            p.get(
                st, workload, f"{clients} clients read {what}, presigned link: errors"
            )
            or 0
            for clients in (1, 10, 50)
        )
        return " · ".join(rates) + f"; {fmt(errors)} errors"

    row(
        "Many readers at once: total MB/s and errors",
        "1, 10 and 50 clients on one version",
        per_storage(lambda st: many(st, "model", "the large file")),
    )
    row(
        "Diff two versions, ms",
        "13,345 entries, one changed; first read, then again",
        per_storage(
            lambda st: f"{fmt(p.get(st, 'environment', 'diff two versions (first read)'))} · "
            f"{fmt(p.get(st, 'environment', 'diff two versions (again)'))}"
        ),
    )
    # Rows added to the skeleton.
    row(
        "Upload a version, s (added)",
        "a dataset: 10,000 files of 100 KiB",
        p.both("dataset", "upload a version", ms),
    )
    row(
        "Upload a version, s (added)",
        "the environment as one archive, 134 MB",
        p.both("environment as one archive", "upload a version", ms),
    )
    row(
        "Many readers at once, small files: files/s and errors (added)",
        "1, 10 and 50 clients, 200 files each",
        per_storage(lambda st: many(st, "environment", "small files")),
    )
    server = " · ".join(
        [
            f"{fmt(p.get('lakefs', 'environment', 'first byte of a small file, LakeFS server'))} ms first byte",
            f"{fmt(p.get('lakefs', 'model', 'read the large file, one client, LakeFS server'))} MB/s one client",
            f"{fmt(p.get('lakefs', 'model', '50 clients read the large file, LakeFS server'))} MB/s 50 clients",
        ]
    )
    rows.append(
        f"| A read through LakeFS's own server (added) | the same files, no pre-signed link | {server} "
        "| no server in the path |"
    )
    return [
        "## Part 1",
        "",
        "| Measure | Workload | LakeFS 1.80 | Our layer on S3 |",
        "|---|---|---|---|",
    ] + rows


# --------------------------------------------------------------------------------------------
# Part 2
# --------------------------------------------------------------------------------------------


def read_runs(folder):
    runs, order = defaultdict(list), []
    path = os.path.join(folder, "runs.jsonl")
    if os.path.exists(path):
        with open(path) as f:
            for line in f:
                record = json.loads(line)
                key = (
                    record["scenario"],
                    record.get("restart") or "",
                    record["candidate"],
                )
                if key not in order:
                    order.append(key)
                runs[key].append(record)
    return runs, order


def flatten(record, prefix=""):
    flat = {}
    for key, value in record.items():
        if isinstance(value, dict):
            flat.update(flatten(value, f"{prefix}{key}."))
        else:
            flat[prefix + key] = value
    return flat


SKIP = {
    "scenario",
    "candidate",
    "repeat",
    "at",
    "ok",
    "error",
    "stderr",
    "start_at",
    "prepared_at",
    "ready_at",
    "errors",
    "restart",
}


def raw_part2(runs, order):
    lines = ["## Part 2: medians over runs", ""]
    for scenario in dict.fromkeys(k[0] for k in order):
        lines += [f"### {scenario}", ""]
        for key in [k for k in order if k[0] == scenario]:
            records = runs[key]
            ok = [flatten(r) for r in records if r.get("ok")]
            title = key[2] + (f" ({key[1]})" if key[1] else "")
            fields = {}
            for r in ok:
                for name, value in r.items():
                    if name not in SKIP:
                        fields.setdefault(name, []).append(value)
            parts = []
            for name, values in fields.items():
                if all(isinstance(v, bool) for v in values):
                    parts.append(f"{name}={'/'.join(str(v) for v in values)}")
                elif all(v is None or isinstance(v, (int, float)) for v in values):
                    present = [float(v) for v in values if v is not None]
                    none = values.count(None)
                    parts.append(
                        f"{name}={spread(present)}"
                        + (f" ({none} none)" if none else "")
                    )
                else:
                    parts.append(
                        f"{name}={'/'.join(str(v) for v in dict.fromkeys(values))}"
                    )
            errors = [str(r.get("error", ""))[:300] for r in records if not r.get("ok")]
            lines.append(
                f"- **{title}**: {len(ok)} ok, {len(records) - len(ok)} failed. "
                + "; ".join(parts)
                + (f". First error: {errors[0]}" if errors else "")
            )
        lines.append("")
    return lines


class Part2:
    def __init__(self, runs):
        self.runs = runs

    def ok(self, scenario, candidate, restart=""):
        return [
            flatten(r)
            for r in self.runs.get((scenario, restart, candidate), [])
            if r.get("ok")
        ]

    def failed(self, scenario, candidate, restart=""):
        records = self.runs.get((scenario, restart, candidate), [])
        return len(records) - len([r for r in records if r.get("ok")])

    def get(self, scenario, candidate, field, restart=""):
        values = [
            r[field]
            for r in self.ok(scenario, candidate, restart)
            if r.get(field) is not None
        ]
        return median([float(v) for v in values])

    def all_true(self, scenario, candidate, field, restart=""):
        values = [r.get(field) for r in self.ok(scenario, candidate, restart)]
        return bool(values) and all(values)


# The servers a candidate's reads go through: their CPU time is the load on the layer.
PATH_SERVERS = {
    "copy-files": ["vfb-lakefs", "vfb-rustfs"],
    "copy-archive": ["vfb-lakefs", "vfb-rustfs"],
    "geesefs": ["file-service", "vfb-lakefs", "vfb-rustfs", "vfb-pg"],
    "juicefs": ["vfb-pg", "vfb-rustfs"],
    "seaweedfs": ["vfb-seaweedfs"],
}


def posix_cell(p, candidate):
    runs = p.ok("posix", candidate)
    if not runs:
        return "–"
    r = runs[0]
    kept = {
        "links": r.get("probe_link_is_link") and r.get("venv_python_is_link"),
        "modes": r.get("probe_script_mode") == "0o755" and r.get("pip_mode") == "0o755",
        "hard links": r.get("probe_hard_link_same_file"),
        "times": r.get("probe_mtime_kept") and r.get("bytecode_matches_source_time"),
    }
    have = [k for k, v in kept.items() if v]
    lost = [k for k, v in kept.items() if not v]
    if not lost:
        return "all kept"
    if not have:
        return "all lost"
    return "kept: " + ", ".join(have) + "; lost: " + ", ".join(lost)


def restart_cell(p, candidate, restart):
    runs = p.ok("restart", candidate, restart)
    if not runs:
        failed = p.failed("restart", candidate, restart)
        return f"{failed} runs failed" if failed else "–"
    held = all(r.get("held_file.works_after_restart") for r in runs)
    stuck = any(r.get("held_file.stuck") for r in runs)
    opens = all(r.get("new_opens.works_after_restart") for r in runs)
    held_gap = median(
        [r["held_file.gap_s"] for r in runs if r.get("held_file.gap_s") is not None]
    )
    open_gap = median(
        [r["new_opens.gap_s"] for r in runs if r.get("new_opens.gap_s") is not None]
    )

    def pause(gap):
        # The readers act every 20 ms, so a gap under 0.1 s is no pause.
        return (
            "without a pause" if gap is None or gap < 0.1 else f"after {fmt(gap, 2)} s"
        )

    if held:
        text = f"open file reads on {pause(held_gap)}"
    elif stuck:
        text = "open file hangs"
    else:
        text = "open file fails for good"
    text += f"; new opens work {pause(open_gap)}" if opens else "; new opens fail"
    return text


def doc_part2(runs, baseline):
    p = Part2(runs)
    rows = []

    def row(measure, workload, cells):
        rows.append(f"| {measure} | {workload} | " + " | ".join(cells) + " |")

    def copies(field, scenario, archive=True, files=True, digits=3):
        parts = []
        if archive and p.get(scenario, "copy-archive", field) is not None:
            parts.append(
                f"{fmt(p.get(scenario, 'copy-archive', field), digits)} archive"
            )
        if files and p.get(scenario, "copy-files", field) is not None:
            parts.append(f"{fmt(p.get(scenario, 'copy-files', field), digits)} files")
        return " · ".join(parts) or "–"

    def mounts(scenario, field):
        return [
            fmt(p.get(scenario, c, field)) for c in ("geesefs", "juicefs", "seaweedfs")
        ]

    pip = f" (today's pip build: {fmt(baseline)} s)" if baseline else ""
    row(
        "Cold start: first Python UDF ready, s",
        "Default environment, on a fresh machine" + pip,
        [copies("cold_s", "start")] + mounts("start", "cold_s"),
    )
    geese_warm = fmt(p.get("start", "geesefs", "warm_s"))
    geese_cache = p.get("start", "geesefs-cache", "warm_s")
    if geese_cache is not None:
        geese_warm += f" · {fmt(geese_cache)} with its cache"
    row(
        "Warm start: the same, s",
        "a machine that read it before",
        [copies("warm_s", "start"), geese_warm]
        + [fmt(p.get("start", c, "warm_s")) for c in ("juicefs", "seaweedfs")],
    )

    def hashed(candidate):
        cold = p.get("start", candidate, "cold_s")
        warm = p.get("start", candidate, "warm_s")
        return "–" if cold is None else f"{fmt(cold)} · {fmt(warm)}"

    row(
        "Start when bytecode skips the file-time check: cold · warm, s (added)",
        "the environment compiled with compileall's unchecked-hash mode",
        [hashed("copy-files-hash") + " files", hashed("geesefs-hash")]
        + ["not needed: times kept"] * 2,
    )
    row(
        "Walk the tree: stat every file, s",
        "13,345 files",
        [fmt(p.get("walk", "copy-archive", "walk_s")) + " (local disk)"]
        + mounts("walk", "walk_s"),
    )
    row(
        "Read the large file, MB/s",
        "one model file, 2 GiB",
        [fmt(p.get("read-large", "copy-files", "mb_per_s")) + " (the copy)"]
        + mounts("read-large", "mb_per_s"),
    )

    def together(candidate):
        ready = p.get("together", candidate, "all_ready_s")
        if ready is None:
            return "–"
        servers = PATH_SERVERS[candidate]
        loads = [
            sum(r.get(f"server_cpu_s.{name}") or 0 for name in servers)
            for r in p.ok("together", candidate)
        ]
        failed = p.failed("together", candidate)
        text = f"{fmt(ready)} s, {fmt(median(loads))} CPU-s"
        return text + (f", {failed} runs failed" if failed else "")

    copy_together = " · ".join(
        f"{together(c)} {label}"
        for c, label in (("copy-archive", "archive"), ("copy-files", "files"))
    )
    row(
        "Units starting together: time and load on the layer",
        "10 units on one version: all ready, s; servers' CPU time",
        [copy_together] + [together(c) for c in ("geesefs", "juicefs", "seaweedfs")],
    )
    row(
        "POSIX: symbolic links, file modes, hard links",
        "the Stage 0 checks, and file times",
        [
            f"{posix_cell(p, 'copy-archive')} (archive) · {posix_cell(p, 'copy-files')} (files)"
        ]
        + [posix_cell(p, c) for c in ("geesefs", "juicefs", "seaweedfs")],
    )
    row(
        "Mount restart: do open files keep working?",
        "a UDF holding files open; the client killed",
        ["no mount"]
        + [restart_cell(p, c, "kill") for c in ("geesefs", "juicefs", "seaweedfs")],
    )
    row(
        "Mount restart, the product's own way (added)",
        "JuiceFS's smooth upgrade; SeaweedFS's handover",
        ["no mount", "none"]
        + [restart_cell(p, c, "upgrade") for c in ("juicefs", "seaweedfs")],
    )
    row(
        "Read a dataset folder: files/s (added)",
        "10,000 files of 100 KiB, 16 threads",
        [fmt(p.get("dataset", "copy-files", "files_per_s")) + " (the copy)"]
        + mounts("dataset", "files_per_s"),
    )
    row(
        "Random reads in the model: MB/s, p95 ms (added)",
        "256 reads of 1 MiB",
        ["–"]
        + [
            f"{fmt(p.get('random-read', c, 'mb_per_s'))}, {fmt(p.get('random-read', c, 'p95_ms'))} ms"
            for c in ("geesefs", "juicefs", "seaweedfs")
        ],
    )

    def publish(fs):
        return " · ".join(
            fmt(p.get("publish", fs, f"{k}_s")) for k in ("env", "model", "dataset")
        )

    row(
        "Publish a version, s (added)",
        "environment · model · dataset",
        [
            "Part 1's LakeFS upload",
            "Part 1's LakeFS upload",
            publish("juicefs"),
            publish("seaweedfs"),
        ],
    )
    return [
        "## Part 2",
        "",
        "| Measure | Workload | Copy to local | GeeseFS on LakeFS (today) | JuiceFS | SeaweedFS |",
        "|---|---|---|---|---|---|",
    ] + rows


def read_baseline(folder):
    """Today's pip build and first UDF, from build-env.sh's lines kept in baseline.txt."""
    path = os.path.join(folder, "baseline.txt")
    if not os.path.exists(path):
        return None
    values = []
    with open(path) as f:
        for line in f:
            for field in line.split():
                if field.startswith("udf_ready_s="):
                    values.append(float(field.split("=", 1)[1]))
    return median(values)


def main():
    folder = sys.argv[1]
    samples = read_samples(os.path.join(folder, "part1"))
    runs, order = read_runs(os.path.join(folder, "part2"))
    summary = ["# File-layer benchmark: every measure", ""] + raw_part1(samples) + [""]
    summary += raw_part2(runs, order)
    doc = (
        ["# File-layer benchmark: the document's tables", ""]
        + doc_part1(samples)
        + [""]
    )
    doc += doc_part2(runs, read_baseline(os.path.join(folder, "part2")))
    for name, lines in (("summary.md", summary), ("doc-tables.md", doc)):
        with open(os.path.join(folder, name), "w") as f:
            f.write("\n".join(lines) + "\n")
    print("\n".join(summary + [""] + doc))


if __name__ == "__main__":
    main()
