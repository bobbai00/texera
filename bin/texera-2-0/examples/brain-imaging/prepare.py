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

"""Prepares a neural-circuit lab's project on whole-brain imaging: seven datasets and five models
(three fitted, two formulas), which load.py puts into a Texera stack, and the file someone brings in
the demo, uploads/SIM-B0041_cell_candidates.csv.

    python prepare.py --out ~/texera-brain-imaging

The project follows Ding et al., "Brain image data processing using collaborative data workflows on
Texera" (Frontiers in Neural Circuits 2024, doi:10.3389/fncir.2024.1398884). That paper turns the
tile images of a TissueCyte microscope into a 3D mouse brain, and names what comes next: registration
to the Allen atlas, and counting cells. Its brain B0039 was traced with rabies virus from dorsal CA1,
so that every neuron sending input there is labelled. This project is that next step, as tables:
candidate cells detected in such a brain, a model that tells labelled neurons from artifacts, and the
count of neurons in each brain region, which is the map of CA1's inputs.

What is real, and downloaded from where its authors published it (nothing is redistributed here):

- The Allen Mouse Brain Common Coordinate Framework (CCFv3): its structures, and its annotation at
  100 um, from the Allen Institute's API and download site. Allen Institute for Brain Science (2011),
  Allen Reference Atlas - Mouse Brain, atlas.brain-map.org; Wang et al., Cell 2020,
  doi:10.1016/j.cell.2020.04.007. The Institute's terms of use allow research and other
  noncommercial use, with this citation.
- The connection strength of each source of input to CA1 excitatory cells, as Sun et al. measured it
  by the same rabies tracing (Cell Reports 2014, doi:10.1016/j.celrep.2014.02.030): the numbers its
  text gives, typed in below.

What is simulated: every brain here. The raw images of the paper's brains are not public, and no cell
of them has been counted in public. The brains named SIM-B00xx are made up by this script: cells
placed inside the real atlas, as many in each region as the published connection strengths give for
the brain's number of starter cells, among artifacts of the kinds a detector picks up; and tiles of
the paper's acquisition (280 sections of 11 x 14 tiles in four channels), with what a tile of that
much tissue would measure. The intensities and shapes are drawn from distributions chosen here, not
measured. Nothing found in these tables is a finding about a mouse.

Each run writes datasets/, models/, uploads/ and truth/ afresh; the downloads stay. The models use
scikit-learn, whose version must be the one the computing units run: a pickled estimator loads only
under the version that saved it. It needs numpy, pandas, scikit-learn and joblib.
"""

import argparse
import gzip
import importlib.util
import json
import pathlib
import shutil
import urllib.request

import joblib
import numpy as np
import pandas as pd
import sklearn
from sklearn.linear_model import LogisticRegression
from sklearn.metrics import accuracy_score, precision_score, recall_score, roc_auc_score
from sklearn.pipeline import Pipeline
from sklearn.preprocessing import PolynomialFeatures, StandardScaler

SOURCES = {
    "structure_graph.json": "https://api.brain-map.org/api/v2/structure_graph_download/1.json",
    # The 316 structures the Institute counts by: "Brain - Summary Structures", structure set 167587189.
    "summary_structures.json": "https://api.brain-map.org/api/v2/data/query.json?criteria=model::Structure,"
    "rma::criteria,structure_sets[id$eq167587189],rma::options[num_rows$eqall]",
    "annotation_100.nrrd": "https://download.alleninstitute.org/informatics-archive/current-release/mouse_ccf/"
    "annotation/ccf_2017/annotation_100.nrrd",
}
EQUATIONS = pathlib.Path(__file__).resolve().parent / "equations"

# The atlas at 100 um: 132 x 80 x 114 voxels, from anterior to posterior, dorsal to ventral, left to right.
VOXEL_UM = 100
AP_UM, DV_UM, ML_UM = 13_200, 8_000, 11_400
MIDLINE_UM = ML_UM / 2
# The twelve divisions a structure is filed under, and the two that are not grey matter.
DIVISIONS = ["Isocortex", "OLF", "HPF", "CTXsp", "STR", "PAL", "TH", "HY", "MB", "P", "MY", "CB"]
NOT_GREY = ["fiber tracts", "VS"]

# How a brain is imaged, as Ding et al. (2024) describe it: 280 coronal sections 50 um apart, cut from the
# cerebellum on, each of 11 x 14 tiles in four channels; a tile is 1,125 um wide and the stage steps 1,017 um, so
# neighbours overlap by a tenth.
SECTIONS = 280
SECTION_UM = 50
TILE_ROWS, TILE_COLUMNS = 11, 14
TILE_STEP_UM = 1_017
TILE_PX = 832
# The sections before the brain's posterior end: agarose only. As many follow its anterior end.
LEAD_SECTIONS = 8
# The brain sits in the middle of the tiles.
MARGIN_ML_UM = (TILE_COLUMNS * TILE_STEP_UM - ML_UM) / 2
MARGIN_DV_UM = (TILE_ROWS * TILE_STEP_UM - DV_UM) / 2

# The injection: dorsal CA1 of the right hemisphere, 1.94 mm behind bregma (the section Sun et al. show) and
# 1.5 mm from the midline. Bregma is taken to be 5.4 mm from the atlas's anterior end.
INJECTION_AP_UM = 5_400 + 1_940
INJECTION_ML_UM = MIDLINE_UM + 1_500

# The connection strength index (CSI) of each source of input to CA1 excitatory starter cells: the number of
# labelled presynaptic neurons for each starter neuron, mean and standard error over five animals, as the text of
# Sun et al. (2014) gives them for its Camk2a-Cre:TVA cases. `regions` are the atlas's structures a source is
# counted in here.
PUBLISHED_CSI = [
    # source, side, cells, mean, se, regions
    ("CA3", "ipsilateral", "putative pyramidal cells", 7.10, 0.28, ["CA3"]),
    ("CA3", "contralateral", "putative pyramidal cells", 3.44, 0.22, ["CA3"]),
    ("CA3", "ipsilateral", "putative inhibitory cells, outside the pyramidal layer", 0.13, 0.03, ["CA3"]),
    ("CA1", "ipsilateral", "putative inhibitory cells, outside the pyramidal layer", 3.26, 0.39, ["CA1"]),
    ("CA1", "contralateral", "pyramidal cells", 0.54, 0.17, ["CA1"]),
    ("CA1", "contralateral", "putative inhibitory cells", 0.01, 0.004, ["CA1"]),
    ("CA2", "ipsilateral", "putative pyramidal cells", 0.47, 0.10, ["CA2"]),
    ("CA2", "contralateral", "putative pyramidal cells", 0.07, 0.01, ["CA2"]),
    ("EC", "ipsilateral", "excitatory cells, mostly of layer 3", 0.54, 0.08, ["ENTl", "ENTm"]),
    ("EC", "contralateral", "", 0.01, 0.01, ["ENTl", "ENTm"]),
    ("subiculum", "not stated", "", 0.81, 0.01, ["SUB"]),
    ("MS-DB", "not stated", "", 0.95, 0.05, ["MS", "NDB"]),
]
# What the simulation adds to the published numbers, since a brain needs them and the paper does not give them:
# how a source of two structures splits between them; that the subiculum's input is ipsilateral; and a strength
# for the three sources the paper calls weak without a number (amygdala, nucleus reuniens, raphe).
SPLIT = {"EC": [0.5, 0.5], "MS-DB": [0.6, 0.4]}
ASSUMED_WEAK = [("BLA", "ipsilateral", 0.03), ("RE", "either", 0.03), ("CS", "either", 0.03)]
# For each true cell, how many artifacts the detector picks up besides, and of which kinds.
ARTIFACTS_PER_CELL = 2.6
ARTIFACT_MIX = {"autofluorescence": 0.50, "vessel": 0.22, "tile seam": 0.18, "tissue edge": 0.10}

# The brains: how many starter cells each has, and the seed its cells are drawn with.
BRAINS = {
    "SIM-B0031": {"starters": 210, "seed": 31},
    "SIM-B0035": {"starters": 380, "seed": 35},
    "SIM-B0039": {"starters": 320, "seed": 39},
    "SIM-B0041": {"starters": 270, "seed": 41},
}
# What the detector measures of each candidate, which is what the cell models read.
CELL_FEATURES = [
    "diameter_um",
    "circularity",
    "mean_red",
    "mean_green",
    "mean_blue",
    "mean_far_red",
    "local_contrast",
    "seam_distance_um",
]
STARTER_FEATURES = ["mean_red", "mean_green", "mean_blue", "mean_far_red"]
TILE_FEATURES = [
    "mean_red",
    "mean_green",
    "mean_blue",
    "mean_far_red",
    "std_red",
    "focus_red",
    "saturated_fraction",
]


def fetch(name: str, cache: pathlib.Path) -> bytes:
    """A source's bytes, downloaded once into the cache."""
    path = cache / name
    if not path.exists():
        cache.mkdir(parents=True, exist_ok=True)
        request = urllib.request.Request(SOURCES[name], headers={"User-Agent": "texera-example/1.0"})
        with urllib.request.urlopen(request, timeout=600) as response:
            path.write_bytes(response.read())
    return path.read_bytes()


def write(folder: pathlib.Path, files: dict) -> None:
    folder.mkdir(parents=True, exist_ok=True)
    for name, content in files.items():
        target = folder / name
        if isinstance(content, pd.DataFrame):
            content.to_csv(target, index=False)
        elif isinstance(content, bytes):
            target.write_bytes(content)
        else:
            target.write_text(content)


def card(folder: pathlib.Path, **fields) -> None:
    """What load.py makes of a folder: its name, description and kind-specific fields."""
    (folder / "card.json").write_text(json.dumps(fields, indent=2) + "\n")


# ---- the atlas ---------------------------------------------------------------------------


def read_nrrd(raw: bytes) -> np.ndarray:
    """The volume of an NRRD file as the Allen Institute writes its annotations: unsigned 32-bit, gzipped."""
    header, _, body = raw.partition(b"\n\n")
    fields = dict(line.split(": ", 1) for line in header.decode().splitlines() if ": " in line)
    if fields.get("type") != "unsigned int" or fields.get("endian") != "little":
        raise SystemExit(f"annotation: not a little-endian unsigned int volume ({fields.get('type')})")
    data = gzip.decompress(body) if fields.get("encoding") == "gzip" else body
    sizes = [int(size) for size in fields["sizes"].split()]
    return np.frombuffer(data, dtype="<u4").reshape(sizes, order="F")


class Atlas:
    """The Allen CCF at 100 um: which structure each voxel is counted in, and what the structures are."""

    def __init__(self, cache: pathlib.Path):
        self.structures = {}
        self._walk(json.loads(fetch("structure_graph.json", cache))["msg"][0], [])
        self.id_of = {structure["acronym"]: sid for sid, structure in self.structures.items()}
        summary = {entry["id"] for entry in json.loads(fetch("summary_structures.json", cache))["msg"]}
        # Counted too, so that every voxel of the brain has a place: the ventricles, and the rest. Fibre tracts are
        # a summary structure already.
        self.counted = summary | {self.id_of[acronym] for acronym in NOT_GREY} | {self.id_of["root"]}
        volume = read_nrrd(fetch("annotation_100.nrrd", cache))
        if volume.shape != (AP_UM // VOXEL_UM, DV_UM // VOXEL_UM, ML_UM // VOXEL_UM):
            raise SystemExit(f"annotation: {volume.shape} is not the atlas at {VOXEL_UM} um")
        ids = np.unique(volume)
        counted_in = np.array([self._counted_in(int(sid)) for sid in ids], dtype=np.int32)
        # 0 outside the brain; otherwise the structure a voxel is counted in.
        self.region = counted_in[np.searchsorted(ids, volume)]
        self.brain = volume > 0
        self.voxels = {}

    def _walk(self, node: dict, path: list) -> None:
        self.structures[node["id"]] = {
            "acronym": node["acronym"].strip(),
            "name": node["name"].strip(),
            "parent": node["parent_structure_id"],
            "color": "#" + node["color_hex_triplet"],
            "path": path + [node["id"]],
        }
        for child in node["children"]:
            self._walk(child, path + [node["id"]])

    def _counted_in(self, sid: int) -> int:
        if sid == 0:
            return 0
        return next(ancestor for ancestor in reversed(self.structures[sid]["path"]) if ancestor in self.counted)

    def acronym(self, region_id: int) -> str:
        return "outside" if region_id == 0 else self.structures[region_id]["acronym"]

    def voxels_of(self, acronym: str, side: str) -> np.ndarray:
        """The voxels counted in a structure, on one side of the midline or on either: their indices."""
        key = (acronym, side)
        if key not in self.voxels:
            found = np.argwhere(self.region == self.id_of[acronym])
            right = found[:, 2] >= ML_UM // VOXEL_UM // 2
            self.voxels[key] = found if side == "either" else found[right if side == "right" else ~right]
        return self.voxels[key]

    def region_at(self, positions: np.ndarray) -> np.ndarray:
        """The structure each position (um) is counted in, 0 where it is outside the brain."""
        index = np.floor(positions / VOXEL_UM).astype(int)
        inside = ((index >= 0) & (index < self.region.shape)).all(axis=1)
        found = np.zeros(len(positions), dtype=np.int32)
        found[inside] = self.region[tuple(index[inside].T)]
        return found

    def table(self) -> pd.DataFrame:
        """The structures cells are counted in, with the volume the annotation gives each."""
        ids, counts = np.unique(self.region[self.region > 0], return_counts=True)
        volume = dict(zip(ids.tolist(), counts.tolist()))
        divisions = {self.id_of[acronym] for acronym in DIVISIONS + NOT_GREY}
        rows = []
        for sid in sorted(self.counted, key=lambda sid: self.structures[sid]["path"]):
            structure = self.structures[sid]
            division = next((ancestor for ancestor in structure["path"] if ancestor in divisions), None)
            parent = structure["parent"]
            rows.append(
                {
                    "region_id": sid,
                    "region": structure["acronym"],
                    "name": "Brain, outside the structures counted" if structure["acronym"] == "root" else structure["name"],
                    "division": self.structures[division]["acronym"] if division else "",
                    "division_name": self.structures[division]["name"] if division else "",
                    "parent_region": self.structures[parent]["acronym"] if parent else "",
                    "depth": len(structure["path"]) - 1,
                    "volume_mm3": round(volume.get(sid, 0) * (VOXEL_UM / 1000) ** 3, 3),
                    "color": structure["color"],
                }
            )
        return pd.DataFrame(rows)


# ---- a brain -----------------------------------------------------------------------------


def section_of(ap: np.ndarray) -> np.ndarray:
    """The section an anterior-posterior position is imaged in: section 1 is cut first, behind the cerebellum."""
    return LEAD_SECTIONS + 1 + np.floor((AP_UM - ap) / SECTION_UM).astype(int)


def plane_of(section: np.ndarray) -> np.ndarray:
    """Where a section's optical plane is from the atlas's anterior end, in um."""
    return AP_UM - (section - LEAD_SECTIONS - 0.5) * SECTION_UM


def within_voxels(voxels: np.ndarray, rng: np.random.Generator) -> np.ndarray:
    """A position (um) somewhere in each voxel."""
    return (voxels + rng.random(voxels.shape)) * VOXEL_UM


def pick(voxels: np.ndarray, count: int, rng: np.random.Generator, centre=None, spread_um=None) -> np.ndarray:
    """`count` positions in a structure's voxels: anywhere in it, or more of them the nearer its voxels are to a
    centre."""
    if count == 0 or len(voxels) == 0:
        return np.empty((0, 3))
    weights = None
    if centre is not None:
        distance = np.linalg.norm((voxels + 0.5) * VOXEL_UM - centre, axis=1)
        weights = np.exp(-(distance**2) / (2 * spread_um**2)) + 1e-12
        weights /= weights.sum()
    return within_voxels(voxels[rng.choice(len(voxels), size=count, p=weights)], rng)


def looks(kinds: np.ndarray, rng: np.random.Generator) -> pd.DataFrame:
    """What the detector measures of each candidate, by what it truly is. Intensities are on the scale of the
    paper's brightness normalization, 0 to 1."""
    count = len(kinds)
    columns = {name: np.zeros(count) for name in ["diameter_um", "circularity", "red", "green", "blue", "far_red", "ground"]}

    def clip(values, low, high):
        return np.clip(values, low, high)

    for kind in np.unique(kinds):
        at = kinds == kind
        n = int(at.sum())
        if kind in ("neuron", "starter"):
            diameter = clip(rng.normal(13.5, 2.4, n), 7, 22)
            circularity = rng.beta(11, 3, n)
            red = 0.20 + 0.72 * rng.beta(4.2, 2.8, n)
            # Some are dim: deep in the section, or weakly infected.
            dim = rng.random(n) < 0.13
            red[dim] = 0.12 + 0.16 * rng.random(int(dim.sum()))
            # And some are cut by the section or by a tile's edge: smaller, and less round.
            cut = rng.random(n) < 0.08
            diameter[cut] = clip(rng.normal(7.5, 1.5, int(cut.sum())), 4, 11)
            circularity[cut] = rng.beta(5, 4, int(cut.sum()))
            # DsRed bleeds into the other channels. A starter cell also carries the helper virus's eGFP, some of
            # them only a little of it.
            green = clip(rng.normal(0.10, 0.03, n) + 0.13 * red, 0.02, 1)
            if kind == "starter":
                green = green + 0.06 + 0.6 * rng.beta(2.0, 3.2, n)
            blue = clip(rng.normal(0.08, 0.025, n) + 0.05 * red, 0.02, 1)
            far_red = clip(rng.normal(0.085, 0.028, n) + 0.07 * red, 0.02, 1)
            ground = clip(rng.normal(0.095, 0.025, n), 0.04, 0.22)
        elif kind == "autofluorescence":
            # Debris and pigment glow in every channel alike.
            diameter = clip(rng.lognormal(np.log(7.5), 0.45, n), 3, 40)
            circularity = rng.beta(6, 3, n)
            base = 0.10 + 0.65 * rng.beta(2.6, 3.6, n)
            red = base * rng.uniform(0.8, 1.15, n)
            green = base * rng.uniform(0.6, 1.2, n)
            blue = base * rng.uniform(0.4, 1.0, n)
            far_red = base * rng.uniform(0.45, 0.95, n)
            # Some are round and mostly red, and pass for a cell.
            tricky = rng.random(n) < 0.13
            green[tricky] *= rng.uniform(0.3, 0.6, int(tricky.sum()))
            blue[tricky] *= rng.uniform(0.25, 0.6, int(tricky.sum()))
            circularity[tricky] = rng.beta(10, 3, int(tricky.sum()))
            diameter[tricky] = clip(rng.normal(12, 3, int(tricky.sum())), 6, 22)
            ground = clip(rng.normal(0.12, 0.035, n), 0.05, 0.3)
        elif kind == "vessel":
            # A stretch of a blood vessel: long, and as bright in far red as in red.
            diameter = clip(rng.normal(19, 7, n), 6, 45)
            circularity = rng.beta(2.8, 6, n)
            red = 0.10 + 0.5 * rng.beta(2.5, 4, n)
            green = red * rng.uniform(0.4, 0.9, n)
            blue = red * rng.uniform(0.3, 0.7, n)
            far_red = red * rng.uniform(0.6, 1.15, n)
            # One cut across is as round and as small as a cell.
            across = rng.random(n) < 0.12
            diameter[across] = clip(rng.normal(11, 3, int(across.sum())), 5, 20)
            circularity[across] = rng.beta(9, 3, int(across.sum()))
            far_red[across] *= rng.uniform(0.4, 0.8, int(across.sum()))
            ground = clip(rng.normal(0.10, 0.03, n), 0.04, 0.25)
        elif kind == "tile seam":
            # Where two tiles overlap and their blend leaves an edge.
            diameter = clip(rng.normal(11, 5, n), 3, 35)
            circularity = rng.beta(4, 4, n)
            red = 0.10 + 0.5 * rng.beta(2.2, 4.5, n)
            green = red * rng.uniform(0.35, 1.0, n)
            blue = red * rng.uniform(0.3, 0.9, n)
            far_red = red * rng.uniform(0.4, 1.0, n)
            ground = clip(rng.normal(0.11, 0.03, n), 0.04, 0.25)
        else:
            # "tissue edge": the bright rim of the tissue against the agarose.
            diameter = clip(rng.lognormal(np.log(10), 0.5, n), 3, 45)
            circularity = rng.beta(3.5, 4, n)
            red = 0.15 + 0.6 * rng.beta(2.5, 3.5, n)
            green = red * rng.uniform(0.4, 1.1, n)
            blue = red * rng.uniform(0.35, 1.0, n)
            far_red = red * rng.uniform(0.4, 1.0, n)
            ground = clip(rng.normal(0.07, 0.03, n), 0.03, 0.2)
        for name, values in [
            ("diameter_um", diameter),
            ("circularity", circularity),
            ("red", red),
            ("green", green),
            ("blue", blue),
            ("far_red", far_red),
            ("ground", ground),
        ]:
            columns[name][at] = values
    red = np.clip(columns["red"], 0, 1)
    return pd.DataFrame(
        {
            "diameter_um": columns["diameter_um"].round(1),
            "circularity": columns["circularity"].round(3),
            "mean_red": red.round(4),
            "mean_green": np.clip(columns["green"], 0, 1).round(4),
            "mean_blue": np.clip(columns["blue"], 0, 1).round(4),
            "mean_far_red": np.clip(columns["far_red"], 0, 1).round(4),
            # How far the candidate stands out of the tissue around it.
            "local_contrast": ((red - columns["ground"]) / columns["ground"]).round(3),
        }
    )


def simulate_brain(atlas: Atlas, brain: str) -> pd.DataFrame:
    """The candidates a detector would find in a brain traced from dorsal CA1: its starter cells, the neurons
    that send them input, and artifacts, each with what it truly is (`truth`)."""
    starters = BRAINS[brain]["starters"]
    rng = np.random.default_rng(BRAINS[brain]["seed"])

    # The starter cells: dorsal CA1 around the injection, the nearer the more.
    ca1 = atlas.voxels_of("CA1", "right")
    dorsal = ca1[ca1[:, 1] * VOXEL_UM < 3_000]
    centres = (dorsal + 0.5) * VOXEL_UM
    near = np.exp(-((centres[:, 0] - INJECTION_AP_UM) ** 2 + (centres[:, 2] - INJECTION_ML_UM) ** 2) / (2 * 350**2))
    near /= near.sum()
    site = (centres * near[:, None]).sum(axis=0)
    opposite = site * [1, 1, -1] + [0, 0, ML_UM]
    positions = [within_voxels(dorsal[rng.choice(len(dorsal), size=starters, p=near)], rng)]
    truths = ["starter"] * starters

    def add(acronym: str, side: str, strength: float, spread_um=None) -> None:
        count = rng.poisson(strength * starters)
        where = {"ipsilateral": "right", "contralateral": "left"}.get(side, "either")
        centre = None if spread_um is None else (opposite if side == "contralateral" else site)
        found = pick(atlas.voxels_of(acronym, where), count, rng, centre, spread_um)
        positions.append(found)
        truths.extend(["neuron"] * len(found))

    for source, side, cells, mean, se, regions in PUBLISHED_CSI:
        # An animal's own strength: the published standard error is of the mean of five.
        strength = max(0.0, rng.normal(mean, se * np.sqrt(5)))
        side = "ipsilateral" if side == "not stated" and source == "subiculum" else side
        shares = SPLIT.get(source, [1.0])
        for acronym, share in zip(regions, shares):
            if acronym in ("CA1", "CA2", "CA3"):
                # Along the hippocampus's long axis, input comes from near the level of the injection. Local
                # interneurons are closer still.
                local = acronym == "CA1" and side == "ipsilateral"
                add(acronym, side, strength * share, 500 if local else 1_600)
            elif acronym == "SUB":
                add(acronym, side, strength * share, 2_000)
            else:
                add(acronym, "either" if side == "not stated" else side, strength * share)
    for acronym, side, strength in ASSUMED_WEAK:
        add(acronym, side, strength)

    cells = sum(len(found) for found in positions)
    counts = {kind: int(round(cells * ARTIFACTS_PER_CELL * share)) for kind, share in ARTIFACT_MIX.items()}
    everywhere = np.argwhere(atlas.brain)
    for kind in ("autofluorescence", "vessel", "tile seam"):
        found = within_voxels(everywhere[rng.choice(len(everywhere), size=counts[kind])], rng)
        if kind == "tile seam":
            # Moved onto the nearest seam between two tiles: half along one axis, half along the other.
            across = rng.random(len(found)) < 0.5
            for axis, margin, chosen in ((1, MARGIN_DV_UM, across), (2, MARGIN_ML_UM, ~across)):
                on_grid = found[chosen, axis] + margin
                seam = np.round(on_grid / TILE_STEP_UM) * TILE_STEP_UM
                found[chosen, axis] = seam + rng.normal(0, 22, int(chosen.sum())) - margin
        positions.append(found)
        truths.extend([kind] * len(found))
    # The rim: voxels of the brain that touch what is not brain.
    padded = np.pad(atlas.brain, 1)
    buried = np.ones_like(atlas.brain)
    for axis in range(3):
        for shift in (-1, 1):
            buried &= np.roll(padded, shift, axis=axis)[1:-1, 1:-1, 1:-1]
    rim = np.argwhere(atlas.brain & ~buried)
    positions.append(within_voxels(rim[rng.choice(len(rim), size=counts["tissue edge"])], rng))
    truths.extend(["tissue edge"] * counts["tissue edge"])

    position = np.vstack(positions)
    truth = np.array(truths)
    order = rng.permutation(len(position))
    position, truth = position[order], truth[order]
    position[:, 1] = np.clip(position[:, 1], 0, DV_UM - 1)
    position[:, 2] = np.clip(position[:, 2], 0, ML_UM - 1)

    section = section_of(position[:, 0])
    on_ml = position[:, 2] + MARGIN_ML_UM
    on_dv = position[:, 1] + MARGIN_DV_UM
    to_seam = np.minimum.reduce(
        [on_ml % TILE_STEP_UM, TILE_STEP_UM - on_ml % TILE_STEP_UM, on_dv % TILE_STEP_UM, TILE_STEP_UM - on_dv % TILE_STEP_UM]
    )
    region = atlas.region_at(position)
    frame = pd.DataFrame(
        {
            "candidate_id": [f"{brain}-{number:06d}" for number in range(1, len(position) + 1)],
            "section": section,
            "tile_row": np.floor(on_dv / TILE_STEP_UM).astype(int),
            "tile_column": np.floor(on_ml / TILE_STEP_UM).astype(int),
            # In the atlas's space: from its anterior end, from its top, and from its left side.
            "ap_um": plane_of(section).round(0).astype(int),
            "dv_um": position[:, 1].round(1),
            "ml_um": position[:, 2].round(1),
            "region_id": region,
            "region": [atlas.acronym(int(sid)) for sid in region],
            "side": np.where(position[:, 2] >= MIDLINE_UM, "ipsilateral", "contralateral"),
        }
    )
    frame = pd.concat([frame, looks(truth, rng)], axis=1)
    frame["seam_distance_um"] = to_seam.round(1)
    frame["truth"] = truth
    return frame


def simulate_tiles(atlas: Atlas, brain: str, candidates: pd.DataFrame) -> pd.DataFrame:
    """What each tile of a brain would measure, from how much of it is tissue and how many labelled cells it
    holds, with what the tile truly is (`truth`): tissue, empty, out of focus, or a bubble in the agarose."""
    rng = np.random.default_rng(BRAINS[brain]["seed"] + 1_000)
    section = np.repeat(np.arange(1, SECTIONS + 1), TILE_ROWS * TILE_COLUMNS)
    row = np.tile(np.repeat(np.arange(TILE_ROWS), TILE_COLUMNS), SECTIONS)
    column = np.tile(np.arange(TILE_COLUMNS), SECTIONS * TILE_ROWS)
    count = len(section)

    # How much of each tile is tissue: the share of its atlas voxels that are brain.
    tissue = np.zeros(count)
    plane = np.floor(plane_of(np.arange(1, SECTIONS + 1)) / VOXEL_UM).astype(int)
    edges_dv = np.floor((np.arange(TILE_ROWS + 1) * TILE_STEP_UM - MARGIN_DV_UM) / VOXEL_UM).astype(int)
    edges_ml = np.floor((np.arange(TILE_COLUMNS + 1) * TILE_STEP_UM - MARGIN_ML_UM) / VOXEL_UM).astype(int)
    for s in range(SECTIONS):
        if not 0 <= plane[s] < atlas.brain.shape[0]:
            continue
        mask = atlas.brain[plane[s]]
        for r in range(TILE_ROWS):
            for c in range(TILE_COLUMNS):
                held = mask[max(edges_dv[r], 0) : max(edges_dv[r + 1], 0), max(edges_ml[c], 0) : max(edges_ml[c + 1], 0)]
                area = (edges_dv[r + 1] - edges_dv[r]) * (edges_ml[c + 1] - edges_ml[c])
                tissue[s * TILE_ROWS * TILE_COLUMNS + r * TILE_COLUMNS + c] = held.sum() / area
    cells = candidates[candidates["truth"].isin(["neuron", "starter"])]
    held = cells.groupby(["section", "tile_row", "tile_column"]).size()
    labelled = held.reindex(pd.MultiIndex.from_arrays([section, row, column])).fillna(0).to_numpy()

    truth = np.where(tissue >= 0.02, "tissue", "empty").astype(object)
    # The focus drifted over three sections in a row, and slips now and then elsewhere.
    drift = rng.integers(60, 220)
    blurred = (tissue >= 0.02) & (
        (np.isin(section, [drift, drift + 1, drift + 2]) & (rng.random(count) < 0.4)) | (rng.random(count) < 0.003)
    )
    truth[blurred] = "out of focus"
    bubble = (tissue < 0.02) & (rng.random(count) < 0.006)
    truth[bubble] = "bubble"

    def channel(agarose: float, glow: float) -> np.ndarray:
        return agarose + tissue * (glow - agarose) * rng.uniform(0.85, 1.15, count) + rng.normal(0, 0.004, count)

    red = channel(0.045, 0.11) + np.minimum(labelled, 60) * 0.0015
    green, blue, far_red = channel(0.06, 0.16), channel(0.05, 0.09), channel(0.04, 0.07)
    spread = 0.006 + tissue * 0.035 * rng.uniform(0.8, 1.2, count) + 0.004 * np.sqrt(labelled)
    # The variance of the image's Laplacian: high where there is fine detail in focus.
    focus = (3 + 45 * np.sqrt(tissue)) * rng.lognormal(0, 0.25, count) + 1.5 * np.sqrt(labelled)
    focus[blurred] *= rng.uniform(0.06, 0.2, int(blurred.sum()))
    spread[blurred] *= 0.6
    saturated = np.clip(rng.normal(0.0004, 0.0003, count), 0, None) + np.minimum(labelled, 60) * 0.00008
    # A bubble scatters the laser: bright in every channel, with a saturated rim.
    lit = rng.uniform(0.15, 0.5, int(bubble.sum()))
    for values, share in ((red, 1.0), (green, 0.9), (blue, 0.8), (far_red, 0.9)):
        values[bubble] += lit * share
    spread[bubble] += lit * 0.4
    focus[bubble] = rng.uniform(8, 30, int(bubble.sum()))
    saturated[bubble] = rng.uniform(0.02, 0.2, int(bubble.sum()))

    return pd.DataFrame(
        {
            "tile_id": [f"{brain}-S{s:03d}-R{r:02d}-C{c:02d}" for s, r, c in zip(section, row, column)],
            "section": section,
            "tile_row": row,
            "tile_column": column,
            "mean_red": np.clip(red, 0, 1).round(4),
            "mean_green": np.clip(green, 0, 1).round(4),
            "mean_blue": np.clip(blue, 0, 1).round(4),
            "mean_far_red": np.clip(far_red, 0, 1).round(4),
            "std_red": spread.round(4),
            "focus_red": focus.round(2),
            "saturated_fraction": saturated.round(5),
            "truth": truth,
            "tissue_fraction": tissue.round(3),
        }
    )


# ---- datasets ----------------------------------------------------------------------------

SIMULATED = (
    "Simulated by prepare.py, not measured: no mouse was imaged for it. It is modelled on the brains of Ding et "
    "al. (Frontiers in Neural Circuits 2024, doi:10.3389/fncir.2024.1398884)"
)

CANDIDATE_COLUMNS = """| Column | Meaning |
| --- | --- |
| candidate_id | The brain, and the candidate's number in it |
| section | The coronal section it was found in, 1 to 280, 50 um apart; section 1 is cut first, behind the cerebellum |
| tile_row, tile_column | The tile of the section it lies in: 11 rows from the top, 14 columns from the left |
| ap_um, dv_um, ml_um | Where it is in the Allen CCF after registration, in um: from the atlas's anterior end, from its top, and from its left side |
| region_id, region | The structure of the Allen CCF it is counted in, by id and by acronym, as in the dataset Allen-CCF-brain-regions; `outside` where it is not in the brain |
| side | `ipsilateral` if it is on the injected side of the midline (the right), else `contralateral` |
| diameter_um | The diameter of a circle of its area |
| circularity | 1 for a circle, less the longer or more ragged it is |
| mean_red, mean_green, mean_blue, mean_far_red | Its mean intensity in each channel, 0 to 1 after brightness normalization. Rabies virus makes a neuron red (DsRed); the helper virus makes a starter cell green too (eGFP) |
| local_contrast | How far its red stands out of the tissue around it: (its red - the surround's) / the surround's |
| seam_distance_um | How far it is from the nearest seam between two tiles of the section |
"""


def regions(atlas: Atlas, out: pathlib.Path) -> pd.DataFrame:
    table = atlas.table()
    folder = out / "datasets" / "allen-ccf-regions"
    write(folder, {"brain_regions.csv": table, "README.md": REGIONS_README.format(count=len(table))})
    card(
        folder,
        name="Allen CCF brain regions",
        description=f"The {len(table)} structures of the mouse brain that cells are counted in: each one's id, acronym, name, the division it belongs to and its volume, from the Allen Mouse Brain Common Coordinate Framework (CCFv3). Join it to cell candidates on region_id or region.",
        message="The CCFv3 structures, with their volumes",
    )
    return table


REGIONS_README = """# Allen CCF brain regions

The {count} structures of the mouse brain that cells are counted in here: the 316 "summary structures" of
the Allen Mouse Brain Common Coordinate Framework (CCFv3), fibre tracts among them, and two more so that
every voxel of the brain has a place: the ventricular systems, and `root` for the rest.

This is real data, read from the Allen Institute's API and its annotation of the atlas at 100 um. Allen
Institute for Brain Science (2011). Allen Reference Atlas - Mouse Brain [brain atlas]. Available from
atlas.brain-map.org. Wang Q, Ding SL, Li Y, et al. The Allen Mouse Brain Common Coordinate Framework: A 3D
Reference Atlas. Cell 2020;181(4):936-953.e20. doi:10.1016/j.cell.2020.04.007. The Institute's terms of use
allow research and other noncommercial use.

| Column | Meaning |
| --- | --- |
| region_id | The structure's id in the Allen ontology |
| region | Its acronym, such as CA1 or ENTl |
| name | Its name |
| division, division_name | The major division it belongs to, by acronym and name: Isocortex, OLF (olfactory areas), HPF (hippocampal formation), CTXsp (cortical subplate), STR (striatum), PAL (pallidum), TH (thalamus), HY (hypothalamus), MB (midbrain), P (pons), MY (medulla), CB (cerebellum), or fiber tracts and VS |
| parent_region | The acronym of the structure it is a part of |
| depth | How many structures are above it in the ontology |
| volume_mm3 | Its volume in both hemispheres together, counted from the 100 um annotation |
| color | The colour the atlas draws it in |

Structures used often here: CA1, CA2, CA3 (the fields of the hippocampus), DG (dentate gyrus), SUB
(subiculum), ENTl and ENTm (lateral and medial entorhinal cortex), MS (medial septal nucleus) and NDB
(diagonal band nucleus).
"""


def published_strengths(out: pathlib.Path) -> pd.DataFrame:
    table = pd.DataFrame(
        [
            {
                "source": source,
                "side": side,
                "cells": cells,
                "connection_strength_index": mean,
                "standard_error": se,
                "regions": "+".join(counted),
            }
            for source, side, cells, mean, se, counted in PUBLISHED_CSI
        ]
    )
    folder = out / "datasets" / "ca1-input-strengths"
    write(folder, {"ca1_input_strengths.csv": table, "README.md": STRENGTHS_README})
    card(
        folder,
        name="CA1 input strengths, Sun 2014",
        description="Published: how many presynaptic neurons each source of input holds for each starter neuron of dorsal CA1 (the connection strength index), as Sun et al. measured it by rabies tracing in five mice (Cell Reports 2014). To compare a traced brain's counts against.",
        message="As the paper's text gives them",
    )
    return table


STRENGTHS_README = """# CA1 input strengths, Sun 2014

How strongly each source of input connects to the excitatory cells of hippocampal CA1, measured by the
rabies tracing that labels a brain's inputs. This is real, published data, typed in from the text of:

Sun Y, Nguyen AQ, Nguyen JP, et al. Cell-type-specific circuit connectivity of hippocampal CA1 revealed
through Cre-dependent rabies tracing. Cell Reports 2014;7(1):269-280. doi:10.1016/j.celrep.2014.02.030.

The connection strength index (CSI) is "the ratio of the number of presynaptic neurons versus the number
of starter neurons". These are the values for the Camk2a-Cre:TVA mice, whose starter cells are CA1's
excitatory cells: mean and standard error over five animals.

| Column | Meaning |
| --- | --- |
| source | Where the presynaptic neurons are, as the paper names it: CA3, CA1, CA2, EC (entorhinal cortex), subiculum, MS-DB (medial septum and diagonal band) |
| side | `ipsilateral` or `contralateral` to the injection, or `not stated` |
| cells | Which of the source's cells, as the paper describes them |
| connection_strength_index | The mean CSI |
| standard_error | Its standard error |
| regions | The structures of the Allen CCF that the source is counted in here, joined by `+` |

The paper also names the amygdala, the reuniens thalamic nucleus and the raphe nucleus as weak sources,
without a number.
"""


def cell_candidates(brain: str, frame: pd.DataFrame, out: pathlib.Path) -> None:
    folder = out / "datasets" / f"{brain.lower()}-cell-candidates"
    table = frame.drop(columns=["truth"])
    write(
        folder,
        {
            f"{brain}_cell_candidates.csv": table,
            "README.md": CANDIDATES_README.format(brain=brain, count=len(table), columns=CANDIDATE_COLUMNS, simulated=SIMULATED),
        },
    )
    card(
        folder,
        name=f"{brain} cell candidates",
        description=f"Simulated: the {len(table):,} candidate cells a detector found in the red channel of brain {brain}, a mouse traced with rabies virus from dorsal CA1 and imaged by serial two-photon tomography. Each has its place in the Allen CCF, its brain region, and its size, shape and brightness in four channels. Most are artifacts: a model has to tell the labelled neurons apart.",
        message="Registered to the Allen CCF",
    )


CANDIDATES_README = """# {brain} cell candidates

The {count:,} candidates that a detector found in the red channel of brain {brain}: bright spots that may
be neurons. The mouse was injected in dorsal CA1 of the right hemisphere with helper viruses and a rabies
virus that carries DsRed, as brain B0039 of Ding et al. was. The rabies virus spreads from the starter cells
to the neurons that send them input, across one synapse, so every labelled neuron in the brain is an input
to dorsal CA1. Counting them by brain region gives the map of CA1's inputs.

Most candidates are not neurons. A detector also picks up autofluorescent debris, stretches of blood
vessels, the seams where two tiles overlap, and the bright rim of the tissue. The team's model
Labeled-neuron-classifier tells them apart from what is measured of each candidate.

{simulated}: its
acquisition (280 sections, 11 x 14 tiles, four channels), its injection site, and the number of neurons
in each region, which follows the connection strengths in the dataset CA1-input-strengths-Sun-2014.

{columns}
A starter cell is a neuron at the injection site that is green as well as red. Dividing a region's
neurons by the number of starter cells gives its connection strength index.
"""


def annotated_candidates(frames: dict, out: pathlib.Path) -> pd.DataFrame:
    """The candidates of two brains that someone labelled by eye: 5,000 of each."""
    parts = []
    for brain, frame in frames.items():
        part = frame.sample(n=5_000, random_state=BRAINS[brain]["seed"]).sort_values("candidate_id")
        part.insert(1, "brain", brain)
        parts.append(part)
    table = pd.concat(parts, ignore_index=True)
    table["label"] = table["truth"].replace({"starter": "neuron"})
    table["is_neuron"] = table["truth"].isin(["neuron", "starter"]).astype(int)
    table["is_starter"] = (table["truth"] == "starter").astype(int)
    table = table.drop(columns=["truth"])
    folder = out / "datasets" / "annotated-cell-candidates"
    brains = " and ".join(frames)
    write(
        folder,
        {
            "annotated_cell_candidates.csv": table,
            "README.md": ANNOTATED_README.format(brains=brains, count=len(table), columns=CANDIDATE_COLUMNS, simulated=SIMULATED),
        },
    )
    card(
        folder,
        name="Annotated cell candidates",
        description=f"Simulated: {len(table):,} cell candidates of brains {brains}, each labelled as a neuron or as the kind of artifact it is (autofluorescence, vessel, tile seam, tissue edge), and whether it is a starter cell. The team's cell models were fitted and checked on these.",
        message="5,000 labelled candidates of each brain",
    )
    return table


ANNOTATED_README = """# Annotated cell candidates

{count:,} cell candidates of brains {brains}, 5,000 of each, with what each one is. The team's models
Labeled-neuron-classifier and Starter-cell-classifier were fitted on the first brain's and checked on the
second's.

{simulated}. The
labels are what the simulation drew, standing in for a neuroscientist's.

{columns}| brain | The brain the candidate is of |
| label | `neuron`, or the kind of artifact: `autofluorescence`, `vessel`, `tile seam`, `tissue edge` |
| is_neuron | 1 for a neuron, 0 for an artifact |
| is_starter | 1 for a starter cell: a neuron at the injection site that carries the helper virus's eGFP |
"""


def tiles(brain: str, frame: pd.DataFrame, out: pathlib.Path) -> None:
    folder = out / "datasets" / f"{brain.lower()}-tile-features"
    table = frame.drop(columns=["truth", "tissue_fraction"])
    write(
        folder,
        {
            f"{brain}_tile_features.csv": table,
            "README.md": TILES_README.format(brain=brain, count=len(table), columns=TILE_COLUMNS_TABLE, simulated=SIMULATED),
        },
    )
    card(
        folder,
        name=f"{brain} tile features",
        description=f"Simulated: what each of the {len(table):,} tiles of brain {brain} measures before stitching (280 sections of 11 x 14 tiles): its mean brightness in four channels, its contrast, its sharpness and its saturated pixels. For checking the quality of the tiles: which are empty, and which are out of focus.",
        message="One row for each tile",
    )


TILE_COLUMNS_TABLE = """| Column | Meaning |
| --- | --- |
| tile_id | The brain, the section, and the tile's row and column |
| section | The coronal section, 1 to 280, 50 um apart; section 1 is cut first, behind the cerebellum |
| tile_row, tile_column | The tile's place in the section: 11 rows from the top, 14 columns from the left |
| mean_red, mean_green, mean_blue, mean_far_red | The tile's mean intensity in each channel, 0 to 1 |
| std_red | The standard deviation of its red channel |
| focus_red | The variance of the Laplacian of its red channel: high where fine detail is in focus |
| saturated_fraction | The share of its pixels that are saturated |
"""

TILES_README = """# {brain} tile features

One row for each of the {count:,} tiles of brain {brain}, as they come off the microscope, before brightness
normalization and stitching: 280 coronal sections, each of 11 x 14 tiles of 832 x 832 pixels. A tile
that holds only agarose can be skipped, and one that is out of focus spoils the section it is stitched
into. The team's model Tile-quality-classifier says which is which.

{simulated}: a
tile's brightness follows how much of it is tissue in the Allen CCF at that section, and how many labelled
cells it holds.

{columns}"""


def annotated_tiles(brain: str, frame: pd.DataFrame, out: pathlib.Path) -> pd.DataFrame:
    """The tiles of one brain that someone looked at: every one out of focus or with a bubble, and a sample of
    the rest."""
    rare = frame[frame["truth"].isin(["out of focus", "bubble"])]
    common = frame[~frame["truth"].isin(["out of focus", "bubble"])].sample(n=6_000, random_state=BRAINS[brain]["seed"])
    table = pd.concat([rare, common]).sort_values("tile_id").drop(columns=["tissue_fraction"])
    table = table.rename(columns={"truth": "label"})
    table["usable"] = (table["label"] == "tissue").astype(int)
    folder = out / "datasets" / "annotated-tiles"
    write(
        folder,
        {
            "annotated_tiles.csv": table,
            "README.md": ANNOTATED_TILES_README.format(brain=brain, count=len(table), columns=TILE_COLUMNS_TABLE, simulated=SIMULATED),
        },
    )
    card(
        folder,
        name="Annotated tiles",
        description=f"Simulated: {len(table):,} tiles of brain {brain}, each labelled as tissue, empty, out of focus or a bubble in the agarose. The team's tile model was fitted and checked on these.",
        message=f"The labelled tiles of {brain}",
    )
    return table


ANNOTATED_TILES_README = """# Annotated tiles

{count:,} tiles of brain {brain} with what each one shows. The team's model Tile-quality-classifier was
fitted on four fifths of them and checked on the rest.

{simulated}. The
labels are what the simulation drew, standing in for a person's.

{columns}| label | `tissue`, `empty` (agarose only), `out of focus`, or `bubble` (a bubble in the agarose, which scatters the laser) |
| usable | 1 for `tissue`, else 0 |
"""


def sections(atlas: Atlas, brain: str, tile_frame: pd.DataFrame, out: pathlib.Path) -> pd.DataFrame:
    """A row for each section: where its plane is in the atlas, and how much tissue it holds."""
    number = np.arange(1, SECTIONS + 1)
    plane = plane_of(number)
    index = np.floor(plane / VOXEL_UM).astype(int)
    inside = (index >= 0) & (index < atlas.brain.shape[0])
    area = np.zeros(SECTIONS)
    area[inside] = atlas.brain[index[inside]].sum(axis=(1, 2)) * (VOXEL_UM / 1000) ** 2
    with_tissue = tile_frame[tile_frame["tissue_fraction"] >= 0.02].groupby("section").size()
    table = pd.DataFrame(
        {
            "section": number,
            "ap_um": plane.round(0).astype(int),
            "tiles_per_row": TILE_COLUMNS,
            "tiles_per_column": TILE_ROWS,
            "tile_width_px": TILE_PX,
            "tile_height_px": TILE_PX,
            "channels": 4,
            "tissue_area_mm2": area.round(2),
            "tiles_with_tissue": number_of(with_tissue, number),
        }
    )
    folder = out / "datasets" / f"{brain.lower()}-sections"
    write(folder, {f"{brain}_sections.csv": table, "README.md": SECTIONS_README.format(brain=brain, simulated=SIMULATED)})
    card(
        folder,
        name=f"{brain} sections",
        description=f"Simulated: the 280 coronal sections of brain {brain}, with where each one's plane is in the Allen CCF, its grid of tiles, and how much tissue it holds. The section metadata that stitching reads.",
        message="One row for each section",
    )
    return table


def number_of(counts: pd.Series, index: np.ndarray) -> np.ndarray:
    return counts.reindex(index).fillna(0).astype(int).to_numpy()


SECTIONS_README = """# {brain} sections

One row for each of the 280 coronal sections of brain {brain}: the metadata that stitching reads for a
section, and where the section is.

{simulated}: the
grid of tiles is the paper's, and the tissue in each section is the Allen CCF's at that plane.

| Column | Meaning |
| --- | --- |
| section | The section, 1 to 280, 50 um apart; section 1 is cut first, behind the cerebellum. The first and the last eight hold only agarose |
| ap_um | Where its optical plane is from the atlas's anterior end, in um; outside 0 to 13,200 for a section beyond the brain |
| tiles_per_row, tiles_per_column | The grid of tiles: 14 across, 11 down |
| tile_width_px, tile_height_px | A tile's size in pixels |
| channels | The colour channels of each tile: red, green, blue and far red |
| tissue_area_mm2 | The area of brain in the section |
| tiles_with_tissue | How many of its 154 tiles hold tissue |
"""

# ---- models ------------------------------------------------------------------------------


def contract(framework, entry, inputs, outputs, **more):
    return {
        "framework": framework,
        "entry": entry,
        "inputs": [{"attributeName": n, "attributeType": t} for n, t in inputs],
        "outputs": [{"attributeName": n, "attributeType": t} for n, t in outputs],
        **more,
    }


def save_model(folder: pathlib.Path, estimator, readme: str, contract: dict, **fields) -> None:
    """A model version's files, contract.json saying what it reads and adds, and what load.py calls it."""
    if not np.isfinite(estimator[-1].coef_).all():
        raise SystemExit(f"{fields['name']}: the fit did not end in finite weights")
    folder.mkdir(parents=True, exist_ok=True)
    joblib.dump(estimator, folder / "model.joblib")
    write(folder, {"README.md": readme, "contract.json": json.dumps(contract, indent=2) + "\n"})
    card(folder, **fields)


def curved_logistic() -> Pipeline:
    """A logistic regression that also weighs each pair of its features together, so that it can learn a rule
    such as "red, but not green"."""
    return Pipeline(
        [
            ("scale", StandardScaler()),
            ("pairs", PolynomialFeatures(2, include_bias=False)),
            ("fit", LogisticRegression(max_iter=5_000)),
        ]
    )


def neuron_classifier(annotated: pd.DataFrame, out: pathlib.Path) -> tuple[Pipeline, dict]:
    """Neuron or artifact, from what is measured of a candidate: fitted on one brain, checked on another."""
    first, second = annotated["brain"].unique()
    train, test = annotated[annotated["brain"] == first], annotated[annotated["brain"] == second]
    model = curved_logistic().fit(train[CELL_FEATURES], train["is_neuron"])
    probability = model.predict_proba(test[CELL_FEATURES])[:, 1]
    said = model.predict(test[CELL_FEATURES])
    metrics = {
        "test_auc": round(roc_auc_score(test["is_neuron"], probability), 3),
        "test_precision": round(precision_score(test["is_neuron"], said), 3),
        "test_recall": round(recall_score(test["is_neuron"], said), 3),
        "train": len(train),
        "test": len(test),
    }
    save_model(
        out / "models" / "labeled-neuron-classifier",
        model,
        NEURON_README.format(sklearn=sklearn.__version__, first=first, second=second, columns=", ".join(f"`{c}`" for c in CELL_FEATURES), **metrics),
        contract=contract(
            "sklearn",
            "model.joblib",
            [(c, "double") for c in CELL_FEATURES],
            [("predicted_neuron", "long"), ("neuron_probability", "double")],
        ),
        name="Labeled neuron classifier",
        description=f"Tells a rabies-labelled neuron from an artifact among the cell candidates of a whole-brain scan, from each candidate's size, shape, brightness in four channels, contrast and distance to a tile seam. Fitted on one brain; on another it never saw: AUC {metrics['test_auc']}, precision {metrics['test_precision']}, recall {metrics['test_recall']}.",
        spec={"framework": "sklearn", "format": "joblib", "task": "classification"},
        message=f"Fitted on {first}, checked on {second} (scikit-learn {sklearn.__version__})",
        metrics=metrics,
    )
    return model, metrics


NEURON_README = """# Labeled neuron classifier

Tells a labelled neuron from an artifact among the candidates a detector finds in the red channel of a
whole-brain scan: autofluorescent debris, stretches of vessel, tile seams and the rim of the tissue. It
is the second step of counting cells, after detection, as in the cell counting of Tyson et al. (PLoS
Comput Biol 2021, doi:10.1371/journal.pcbi.1009074), with a small model on measured features in place
of a deep network on image cubes.

It is for brains traced with a red label (DsRed, tdTomato or mCherry) and imaged in four channels, with
intensities normalized to 0 to 1. It has been checked only on simulated brains.

A logistic regression over the features and their pairwise products, fitted with scikit-learn {sklearn}
on the {train} annotated candidates of {first}. On the {test} of {second}, a brain it never saw: AUC
{test_auc}; at a threshold of 0.5, precision {test_precision} and recall {test_recall}.

It reads {columns}. predict adds `predicted_neuron`, 1 for a neuron, and predict_proba gives
`neuron_probability`, the probability that the candidate is one.

Some artifacts still pass: expect a few false neurons scattered over the whole brain, so a region with
only a handful of neurons may hold none.
"""


def starter_classifier(annotated: pd.DataFrame, out: pathlib.Path) -> tuple[Pipeline, dict]:
    """Starter cell or input neuron, among neurons: a starter cell is green as well as red."""
    neurons = annotated[annotated["is_neuron"] == 1]
    first, second = annotated["brain"].unique()
    train, test = neurons[neurons["brain"] == first], neurons[neurons["brain"] == second]
    model = Pipeline([("scale", StandardScaler()), ("fit", LogisticRegression(max_iter=5_000))])
    model.fit(train[STARTER_FEATURES], train["is_starter"])
    probability = model.predict_proba(test[STARTER_FEATURES])[:, 1]
    said = model.predict(test[STARTER_FEATURES])
    metrics = {
        "test_auc": round(roc_auc_score(test["is_starter"], probability), 3),
        "test_precision": round(precision_score(test["is_starter"], said), 3),
        "test_recall": round(recall_score(test["is_starter"], said), 3),
        "train": len(train),
        "test": len(test),
    }
    save_model(
        out / "models" / "starter-cell-classifier",
        model,
        STARTER_README.format(sklearn=sklearn.__version__, first=first, second=second, columns=", ".join(f"`{c}`" for c in STARTER_FEATURES), **metrics),
        contract=contract(
            "sklearn",
            "model.joblib",
            [(c, "double") for c in STARTER_FEATURES],
            [("predicted_starter", "long"), ("starter_probability", "double")],
        ),
        name="Starter cell classifier",
        description=f"Tells a starter cell from an input neuron among the labelled neurons of a rabies-traced brain: a starter cell is green (the helper virus's eGFP) as well as red. Apply it to candidates already classified as neurons. AUC {metrics['test_auc']} on a brain it never saw.",
        spec={"framework": "sklearn", "format": "joblib", "task": "classification"},
        message=f"Fitted on the neurons of {first}, checked on those of {second} (scikit-learn {sklearn.__version__})",
        metrics=metrics,
    )
    return model, metrics


STARTER_README = """# Starter cell classifier

Among the labelled neurons of a rabies-traced brain, tells the starter cells from the neurons that send
them input. A starter cell took up the helper virus as well as the rabies virus, so it is green (eGFP)
as well as red (DsRed); an input neuron is red only. The number of starter cells is what a region's
neurons are divided by to give its connection strength index.

Apply it to candidates that are neurons, after the Labeled neuron classifier: it says nothing sensible
of an artifact. It has been checked only on simulated brains.

A logistic regression fitted with scikit-learn {sklearn} on the {train} annotated neurons of {first}.
On the {test} of {second}, a brain it never saw: AUC {test_auc}; at a threshold of 0.5, precision
{test_precision} and recall {test_recall}.

It reads {columns}. predict adds `predicted_starter`, 1 for a starter cell, and predict_proba gives
`starter_probability`.
"""


def tile_classifier(annotated: pd.DataFrame, out: pathlib.Path) -> dict:
    """What a tile shows, from what it measures: fitted on four fifths of the labelled tiles."""
    test = annotated.sample(frac=0.2, random_state=7)
    train = annotated.drop(test.index)
    model = curved_logistic().fit(train[TILE_FEATURES], train["label"])
    said = model.predict(test[TILE_FEATURES])
    usable = model.predict_proba(test[TILE_FEATURES])[:, list(model.classes_).index("tissue")]
    blurred = test["label"] == "out of focus"
    metrics = {
        "test_accuracy": round(accuracy_score(test["label"], said), 3),
        "test_auc_usable": round(roc_auc_score(test["usable"], usable), 3),
        "test_recall_out_of_focus": round(float((said[blurred] == "out of focus").mean()), 3),
        "train": len(train),
        "test": len(test),
    }
    save_model(
        out / "models" / "tile-quality-classifier",
        model,
        TILE_README.format(sklearn=sklearn.__version__, columns=", ".join(f"`{c}`" for c in TILE_FEATURES), classes=", ".join(f"`{c}`" for c in model.classes_), **metrics),
        contract=contract(
            "sklearn",
            "model.joblib",
            [(c, "double") for c in TILE_FEATURES],
            [("tile_class", "string"), ("usable_probability", "double")],
            classes=list(model.classes_),
        ),
        name="Tile quality classifier",
        description=f"Says what a tile of a TissueCyte section shows before stitching: tissue, empty (agarose only), out of focus, or a bubble, from its brightness in four channels, its contrast, its sharpness and its saturated pixels. Accuracy {metrics['test_accuracy']} on tiles it never saw; it finds {metrics['test_recall_out_of_focus']:.0%} of the out-of-focus ones.",
        spec={"framework": "sklearn", "format": "joblib", "task": "classification"},
        message=f"Fitted on four fifths of the annotated tiles (scikit-learn {sklearn.__version__})",
        metrics=metrics,
    )
    return metrics


TILE_README = """# Tile quality classifier

Says what a tile shows as it comes off the microscope, before brightness normalization and stitching:
`tissue`, `empty` (agarose only, which can be skipped), `out of focus` (which spoils the section it is
stitched into, and is worth imaging again), or `bubble` (a bubble in the agarose).

It is for the tiles of a TissueCyte brain in four channels, with intensities on a scale of 0 to 1. It
has been checked only on simulated tiles.

A logistic regression over the features and their pairwise products, fitted with scikit-learn {sklearn}
on {train} annotated tiles. On {test} it never saw: accuracy {test_accuracy}; it finds
{test_recall_out_of_focus:.0%} of the out-of-focus tiles; and for telling usable tissue from the rest, AUC
{test_auc_usable}.

It reads {columns}. predict adds `tile_class`, one of {classes}. predict_proba gives a probability for
each class, in the order of the model's `classes_` (also in contract.json): `usable_probability` is the
one of `tissue`.
"""


def worked(module, examples: list, name: str) -> None:
    """Stops if a formula disagrees with an example worked by hand."""
    for row, expected in examples:
        said = module.predict(None, pd.DataFrame([row])).iloc[0]
        for column, value in expected.items():
            if said[column] != value:
                raise SystemExit(f"{name}: {row} gives {column} {said[column]}, not {value}")


def formula(out: pathlib.Path, folder: str, file: str, name: str, what: str, reads: list, adds: list, examples: list) -> str:
    """A published formula as a model version: its file, a card, and what it reads and adds."""
    source = (EQUATIONS / file).read_bytes()
    spec = importlib.util.spec_from_file_location(file, EQUATIONS / file)
    module = importlib.util.module_from_spec(spec)
    spec.loader.exec_module(module)
    worked(module, examples, name)
    target = out / "models" / folder
    write(
        target,
        {
            "model.py": source,
            "README.md": FORMULA_README.format(
                name=name,
                what=what,
                doc=module.__doc__.strip(),
                reads=", ".join(f"`{column}`" for column, _ in reads),
                adds=", ".join(f"`{column}`" for column, _ in adds),
            ),
            "contract.json": json.dumps(contract("python", "model.py", reads, adds), indent=2) + "\n",
        },
    )
    card(
        target,
        name=name,
        description=what,
        spec={"framework": "python", "format": "python", "task": "formula"},
        message="The formula, checked against an example worked by hand",
        metrics={"checked_examples": len(examples)},
    )
    return name


FORMULA_README = """# {name}

{what}

A formula, computed as written: nothing here was fitted.

{doc}

It reads {reads}, and adds {adds}. A row missing any of what it reads gets no value.
"""


def formulas(out: pathlib.Path) -> list[str]:
    return [
        formula(
            out,
            "connection-strength-index",
            "connection_strength_index.py",
            "Connection strength index",
            "How strongly a brain region connects to the starter cells of a rabies-traced brain: its labelled presynaptic neurons for each starter neuron (Sun et al., Cell Reports 2014). Run it on a table of neurons counted by region, with the brain's number of starter cells in each row.",
            [("input_neurons", "integer"), ("starter_neurons", "integer")],
            [("connection_strength_index", "double")],
            [
                ({"input_neurons": 2272, "starter_neurons": 320}, {"connection_strength_index": 7.1}),
                ({"input_neurons": 173, "starter_neurons": 320}, {"connection_strength_index": 0.54}),
            ],
        ),
        formula(
            out,
            "neuron-density",
            "neuron_density.py",
            "Neuron density",
            "How densely a brain region is labelled: its neurons for each cubic millimetre of its volume. Run it on a table of neurons counted by region, joined to the regions' volumes.",
            [("neurons", "integer"), ("volume_mm3", "double")],
            [("neurons_per_mm3", "double")],
            [({"neurons": 1500, "volume_mm3": 6.289}, {"neurons_per_mm3": 238.5})],
        ),
    ]


# ---- what the demo should find ------------------------------------------------------------


def expected(brain: str, frame: pd.DataFrame, neuron_model: Pipeline, starter_model: Pipeline) -> dict:
    """What applying the team's models to a brain gives, and what was truly drawn: for the tests, and for whoever
    checks an answer of the agent's."""
    scored = frame.copy()
    scored["predicted_neuron"] = neuron_model.predict(scored[CELL_FEATURES])
    neurons = scored[scored["predicted_neuron"] == 1].copy()
    neurons["predicted_starter"] = starter_model.predict(neurons[STARTER_FEATURES])
    starters = int(neurons["predicted_starter"].sum())
    by_region = neurons.groupby("region").size().sort_values(ascending=False)
    by_side = neurons.groupby(["region", "side"]).size().sort_values(ascending=False)
    truly = frame[frame["truth"].isin(["neuron", "starter"])]
    return {
        "brain": brain,
        "candidates": len(frame),
        "true_neurons": len(truly),
        "true_starters": int((frame["truth"] == "starter").sum()),
        "predicted_neurons": len(neurons),
        "predicted_starters": starters,
        "predicted_contralateral": int((neurons["side"] == "contralateral").sum()),
        "top_regions": [{"region": region, "neurons": int(count)} for region, count in by_region.head(12).items()],
        "top_regions_by_side": [
            {"region": region, "side": side, "neurons": int(count)} for (region, side), count in by_side.head(12).items()
        ],
        "true_by_region": {region: int(count) for region, count in truly.groupby("region").size().sort_values(ascending=False).head(12).items()},
    }


def main() -> None:
    parser = argparse.ArgumentParser(description=__doc__, formatter_class=argparse.RawDescriptionHelpFormatter)
    parser.add_argument("--out", type=pathlib.Path, required=True, help="where the project's files go")
    parser.add_argument("--cache", type=pathlib.Path, help="where the downloads are kept (default: <out>/downloads)")
    args = parser.parse_args()
    out = args.out.expanduser()
    # An earlier run's files go first: load.py loads every file of a folder, so one this run no longer writes
    # would be loaded with the rest.
    for written in ("datasets", "models", "uploads", "truth"):
        shutil.rmtree(out / written, ignore_errors=True)
    # numpy's matrix products on Apple's Accelerate warn of overflows that do not happen: what is fitted is checked
    # to be finite instead.
    np.seterr(divide="ignore", over="ignore", invalid="ignore")
    atlas = Atlas(args.cache or out / "downloads")

    table = regions(atlas, out)
    published_strengths(out)
    brains = {brain: simulate_brain(atlas, brain) for brain in BRAINS}
    cell_candidates("SIM-B0039", brains["SIM-B0039"], out)
    annotated = annotated_candidates({brain: brains[brain] for brain in ("SIM-B0031", "SIM-B0035")}, out)
    tile_frame = simulate_tiles(atlas, "SIM-B0039", brains["SIM-B0039"])
    tiles("SIM-B0039", tile_frame, out)
    sections(atlas, "SIM-B0039", tile_frame, out)
    labelled_tiles = annotated_tiles("SIM-B0031", simulate_tiles(atlas, "SIM-B0031", brains["SIM-B0031"]), out)
    # The file someone brings in the demo: a brain the team has not loaded.
    write(out / "uploads", {"SIM-B0041_cell_candidates.csv": brains["SIM-B0041"].drop(columns=["truth"])})
    print(
        f"datasets: {len(table)} brain regions, "
        + ", ".join(f"{len(frame):,} candidates of {brain}" for brain, frame in brains.items())
        + f", {len(annotated):,} annotated candidates, {len(tile_frame):,} tiles, {len(labelled_tiles):,} annotated tiles"
    )

    neuron_model, neuron_metrics = neuron_classifier(annotated, out)
    starter_model, starter_metrics = starter_classifier(annotated, out)
    print("labeled neuron classifier", neuron_metrics)
    print("starter cell classifier", starter_metrics)
    print("tile quality classifier", tile_classifier(labelled_tiles, out))
    print("formulas", formulas(out))

    (out / "truth").mkdir(parents=True, exist_ok=True)
    for brain in ("SIM-B0039", "SIM-B0041"):
        found = expected(brain, brains[brain], neuron_model, starter_model)
        (out / "truth" / f"{brain}.json").write_text(json.dumps(found, indent=2) + "\n")
        top = ", ".join(f"{entry['region']} {entry['neurons']}" for entry in found["top_regions"][:6])
        print(
            f"{brain}: {found['predicted_neurons']:,} neurons of {found['candidates']:,} candidates "
            f"({found['true_neurons']:,} drawn), {found['predicted_starters']} starter cells ({found['true_starters']} drawn); {top}"
        )
    print(f"written to {out}, models fitted with scikit-learn {sklearn.__version__}")


if __name__ == "__main__":
    main()
