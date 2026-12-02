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

"""Prepares a brain-imaging lab's demo: two datasets and one fitted model, which load.py puts into a
Texera stack, and a file someone may bring to the chat, uploads/another_brain_spots.csv.

    python prepare.py --out ~/texera-prototype-brain-imaging

The lab wants to know which parts of a mouse brain send signals to CA1, a spot in the hippocampus. A
virus made every neuron that does glow red, and a scan of the brain found bright spots. Most of them are
not neurons: glowing dust, stretches of blood vessel, the seams between the microscope's tiles, the edge
of the tissue. A model tells the neurons apart, and they are counted in each brain region.

It follows Ding et al., "Brain image data processing using collaborative data workflows on Texera"
(Frontiers in Neural Circuits 2024, doi:10.3389/fncir.2024.1398884). That paper turns the tile images of
a TissueCyte microscope into a 3D mouse brain, and names what comes next: registration to the Allen atlas,
and counting cells. Its brain B0039 was traced from dorsal CA1 with a rabies virus, as here.

What is real, and downloaded from where its authors published it (nothing is redistributed here):

- The Allen Mouse Brain Common Coordinate Framework (CCFv3): its structures, and its annotation at
  100 um, from the Allen Institute's API and download site. Allen Institute for Brain Science (2011),
  Allen Reference Atlas - Mouse Brain, atlas.brain-map.org; Wang et al., Cell 2020,
  doi:10.1016/j.cell.2020.04.007. The Institute's terms of use allow research and other
  noncommercial use, with this citation.
- The connection strength of each source of input to CA1 excitatory cells, as Sun et al. measured it
  by the same rabies tracing (Cell Reports 2014, doi:10.1016/j.celrep.2014.02.030): the numbers its
  text gives, typed in below. They say how many neurons each region of a brain here has.

What is simulated: every brain here. The raw images of the paper's brains are not public, and no cell
of them has been counted in public. The brains named SIM-B00xx are made up by this script: cells placed
inside the real atlas, as many in each region as the published connection strengths give for the
brain's number of starter cells, among the junk a detector picks up, with what a detector would measure
of each spot. The brightness and shapes are drawn from distributions chosen here, not measured. Nothing
found in these tables is a finding about a mouse.

Each run writes datasets/, models/, uploads/ and truth/ afresh; the downloads stay. The model uses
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
from sklearn.metrics import precision_score, recall_score, roc_auc_score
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

# The atlas at 100 um: 132 x 80 x 114 voxels, from anterior to posterior, dorsal to ventral, left to right.
VOXEL_UM = 100
AP_UM, DV_UM, ML_UM = 13_200, 8_000, 11_400
MIDLINE_UM = ML_UM / 2
# What is not grey matter: the fibre tracts and the ventricles.
# The major divisions of the brain in the atlas, which a region of the table is said to be in.
DIVISIONS = ["Isocortex", "OLF", "HPF", "CTXsp", "STR", "PAL", "TH", "HY", "MB", "P", "MY", "CB"]
NOT_GREY = ["fiber tracts", "VS"]
# The published formulas a lab uses on its counts, each a model version of its own.
EQUATIONS = pathlib.Path(__file__).resolve().parent / "equations"

# How a brain is imaged, as Ding et al. (2024) describe it: 280 coronal sections 50 um apart, cut from the
# cerebellum on, each of 11 x 14 tiles in four channels; a tile is 1,125 um wide and the stage steps 1,017 um, so
# neighbours overlap by a tenth.
SECTION_UM = 50
TILE_ROWS, TILE_COLUMNS = 11, 14
TILE_STEP_UM = 1_017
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
# For each true cell, how many spots of junk the detector picks up besides, and of which kinds.
ARTIFACTS_PER_CELL = 2.6
ARTIFACT_MIX = {"autofluorescence": 0.50, "vessel": 0.22, "tile seam": 0.18, "tissue edge": 0.10}

# The brains: how many starter cells each has, and the seed its cells are drawn with. The lab studies SIM-B0039,
# its model learned from SIM-B0031 and was checked on SIM-B0035, and SIM-B0041 is the file someone may bring.
BRAINS = {
    "SIM-B0031": {"starters": 210, "seed": 31},
    "SIM-B0035": {"starters": 380, "seed": 35},
    "SIM-B0039": {"starters": 320, "seed": 39},
    "SIM-B0041": {"starters": 270, "seed": 41},
}
# What the detector measures of each spot, which is what the model reads.
SPOT_FEATURES = [
    "diameter_um",
    "circularity",
    "mean_red",
    "mean_green",
    "mean_blue",
    "mean_far_red",
    "local_contrast",
    "seam_distance_um",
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

    def acronym(self, region_id: int) -> str:
        return "outside" if region_id == 0 else self.structures[region_id]["acronym"]

    def name(self, region_id: int) -> str:
        if region_id == 0:
            return "Outside the brain"
        structure = self.structures[region_id]
        return "Elsewhere in the brain" if structure["acronym"] == "root" else structure["name"]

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
    """What the detector measures of each spot, by what it truly is. Intensities are on the scale of the paper's
    brightness normalization, 0 to 1."""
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
            # How far the spot stands out of the tissue around it.
            "local_contrast": ((red - columns["ground"]) / columns["ground"]).round(3),
        }
    )


def simulate_brain(atlas: Atlas, brain: str) -> pd.DataFrame:
    """The spots a detector would find in a brain traced from dorsal CA1: its starter cells, the neurons that send
    them input, and junk, each with what it truly is (`truth`)."""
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

    on_ml = position[:, 2] + MARGIN_ML_UM
    on_dv = position[:, 1] + MARGIN_DV_UM
    to_seam = np.minimum.reduce(
        [on_ml % TILE_STEP_UM, TILE_STEP_UM - on_ml % TILE_STEP_UM, on_dv % TILE_STEP_UM, TILE_STEP_UM - on_dv % TILE_STEP_UM]
    )
    region = atlas.region_at(position)
    frame = pd.DataFrame(
        {
            "spot_id": [f"{brain}-{number:06d}" for number in range(1, len(position) + 1)],
            "region": [atlas.acronym(int(sid)) for sid in region],
            "region_name": [atlas.name(int(sid)) for sid in region],
            # The virus is injected on the right.
            "side": np.where(position[:, 2] >= MIDLINE_UM, "right", "left"),
            # In the atlas's space: from its front, from its top, and from its left side. A spot is in the plane of
            # the section it was imaged in.
            "ap_um": plane_of(section_of(position[:, 0])).round(0).astype(int),
            "dv_um": position[:, 1].round(1),
            "ml_um": position[:, 2].round(1),
        }
    )
    frame = pd.concat([frame, looks(truth, rng)], axis=1)
    frame["seam_distance_um"] = to_seam.round(1)
    frame["truth"] = truth
    return frame


# ---- datasets ----------------------------------------------------------------------------

SIMULATED = (
    "Simulated by prepare.py, not measured: no mouse was imaged for it. It is modelled on the brains of Ding et "
    "al. (Frontiers in Neural Circuits 2024, doi:10.3389/fncir.2024.1398884)"
)

SPOT_COLUMNS = """| Column | Meaning |
| --- | --- |
| spot_id | The brain, and the spot's number in it |
| region | The brain region it is in, by its short name in the Allen atlas, such as CA3; `outside` where it is not in the brain |
| region_name | The region's full name, such as Field CA3 |
| side | The side of the brain it is on, `right` or `left`. The virus was injected on the right |
| ap_um, dv_um, ml_um | Where it is in the Allen atlas, in micrometres: from the front, from the top, and from the left side |
| diameter_um | Its size: the diameter of a circle of its area, in micrometres |
| circularity | 1 for a circle, less the longer or more ragged it is |
| mean_red, mean_green, mean_blue, mean_far_red | How bright it is in each of the scan's four colours, 0 to 1. A labelled neuron is red; a cell where the virus started is green too |
| local_contrast | How much it stands out of the tissue around it: (its red - the surround's) / the surround's |
| seam_distance_um | How far it is from the nearest seam between two of the microscope's tiles |
"""


def brain_spots(frame: pd.DataFrame, out: pathlib.Path) -> None:
    """The spots of the brain the lab studies."""
    folder = out / "datasets" / "mouse-brain-spots"
    table = frame.drop(columns=["truth"])
    write(
        folder,
        {
            "mouse_brain_spots.csv": table,
            "README.md": SPOTS_README.format(count=len(table), columns=SPOT_COLUMNS, simulated=SIMULATED),
        },
    )
    card(
        folder,
        name="Mouse brain spots",
        description=f"Simulated: the {len(table):,} bright spots a scan found in one mouse brain, in which a virus made every neuron that sends signals to CA1, a spot in the hippocampus, glow red. Most spots are not neurons but dust, blood vessels, tile seams or the edge of the tissue. For each spot: its brain region, where it is, and its size, shape and colour.",
        message="The spots of one scan, placed in the Allen atlas",
    )


SPOTS_README = """# Mouse brain spots

The {count:,} bright spots that a scan found in one mouse brain.

The lab wants to know which parts of the brain send signals to CA1, a spot in the hippocampus. So a virus
was injected into CA1, on the right side of the brain, and it made every neuron that sends signals there
glow red: a rabies virus, which crosses one connection backwards. Counting the red neurons in each brain
region shows where CA1's input comes from.

Most spots are not neurons. The detector also picks up glowing dust, stretches of blood vessel, the seams
where two of the microscope's tiles overlap, and the bright edge of the tissue. The lab's model
Neuron-finder tells the neurons apart from how each spot looks.

{simulated}, whose brain B0039 was traced in this way. How many neurons each region has follows what
Sun et al. measured by the same tracing (Cell Reports 2014, doi:10.1016/j.celrep.2014.02.030).

{columns}"""


def checked_spots(frames: dict, out: pathlib.Path) -> pd.DataFrame:
    """The spots of two brains that someone checked by eye: 5,000 of each."""
    parts = []
    for brain, frame in frames.items():
        part = frame.sample(n=5_000, random_state=BRAINS[brain]["seed"]).sort_values("spot_id")
        part.insert(1, "brain", brain)
        parts.append(part)
    table = pd.concat(parts, ignore_index=True)
    table["label"] = table["truth"].replace({"starter": "neuron", "autofluorescence": "dust"})
    table["is_neuron"] = table["truth"].isin(["neuron", "starter"]).astype(int)
    table = table.drop(columns=["truth"])
    folder = out / "datasets" / "checked-spots"
    brains = " and ".join(frames)
    write(
        folder,
        {
            "checked_spots.csv": table,
            "README.md": CHECKED_README.format(brains=brains, count=len(table), columns=SPOT_COLUMNS, simulated=SIMULATED),
        },
    )
    card(
        folder,
        name="Checked spots",
        description=f"Simulated: {len(table):,} bright spots of two other mouse brains, {brains}, each checked by eye: a neuron, or which kind of junk it is (dust, blood vessel, tile seam, tissue edge). The model Neuron-finder learned from them.",
        message="5,000 checked spots of each brain",
    )
    return table


CHECKED_README = """# Checked spots

{count:,} bright spots of two mouse brains, {brains}, 5,000 of each, with what each one is, as someone
checked it by eye. The lab's model Neuron-finder learned from the first brain's spots, and was checked on
the second's.

{simulated}. What each spot is was drawn by the simulation, standing in for a person's checking.

{columns}| brain | The brain the spot is of |
| label | `neuron`, or the kind of junk: `dust`, `vessel`, `tile seam`, `tissue edge` |
| is_neuron | 1 for a neuron, 0 for junk |
"""

# ---- the model ---------------------------------------------------------------------------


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


def neuron_finder(checked: pd.DataFrame, out: pathlib.Path) -> tuple[Pipeline, dict]:
    """Neuron or not, from how a spot looks: learned from one brain's checked spots, checked on the other's."""
    first, second = checked["brain"].unique()
    train, test = checked[checked["brain"] == first], checked[checked["brain"] == second]
    model = curved_logistic().fit(train[SPOT_FEATURES], train["is_neuron"])
    probability = model.predict_proba(test[SPOT_FEATURES])[:, 1]
    said = model.predict(test[SPOT_FEATURES])
    metrics = {
        "test_auc": round(roc_auc_score(test["is_neuron"], probability), 3),
        "test_precision": round(precision_score(test["is_neuron"], said), 3),
        "test_recall": round(recall_score(test["is_neuron"], said), 3),
        "train": len(train),
        "test": len(test),
    }
    save_model(
        out / "models" / "neuron-finder",
        model,
        FINDER_README.format(sklearn=sklearn.__version__, first=first, second=second, columns=", ".join(f"`{c}`" for c in SPOT_FEATURES), **metrics),
        contract=contract(
            "sklearn",
            "model.joblib",
            [(c, "double") for c in SPOT_FEATURES],
            [("predicted_neuron", "long"), ("neuron_probability", "double")],
        ),
        name="Neuron finder",
        description=f"Says whether a bright spot in a scan of a mouse brain is a neuron, from its size, shape and colour. Learned from the checked spots of one brain; on another brain it never saw, it found {metrics['test_recall']:.0%} of the neurons, and {metrics['test_precision']:.0%} of the spots it called neurons were neurons.",
        spec={"framework": "sklearn", "format": "joblib", "task": "classification"},
        message=f"Learned from {first}, checked on {second} (scikit-learn {sklearn.__version__})",
        metrics=metrics,
    )
    return model, metrics


FINDER_README = """# Neuron finder

Says whether a bright spot in a scan of a mouse brain is a neuron that glows red, or junk: glowing dust, a
stretch of blood vessel, a seam between two of the microscope's tiles, or the edge of the tissue. It looks
only at what was measured of the spot: its size, its shape, how bright it is in each of the scan's four
colours, how much it stands out of the tissue around it, and how far it is from a tile seam. Counting the
neurons of a whole-brain scan takes this step after the spots are found, as in the cell counting of Tyson
et al. (PLoS Comput Biol 2021, doi:10.1371/journal.pcbi.1009074), which classifies the images with a deep
network instead.

It is for brains labelled red (DsRed, tdTomato or mCherry) and scanned in four colours, with brightness
from 0 to 1. It has been checked only on simulated brains.

A logistic regression over the measurements and their pairwise products, fitted with scikit-learn
{sklearn} on the {train:,} checked spots of {first}. On the {test:,} of {second}, a brain it never saw, it
found {test_recall:.0%} of the neurons (recall {test_recall}), and {test_precision:.0%} of the spots it
called neurons were neurons (precision {test_precision}); AUC {test_auc}.

It reads {columns}. predict adds `predicted_neuron`, 1 for a neuron, and predict_proba gives
`neuron_probability`, the chance that the spot is one.

Some junk still passes: expect a few false neurons scattered over the whole brain, so a region with only a
handful of neurons may hold none.
"""


# ---- what the demo should find ------------------------------------------------------------


# ---- what a lab keeps beside its brains: the atlas's regions, the published inputs, its formulas ----------


def brain_regions(atlas: Atlas, out: pathlib.Path) -> pd.DataFrame:
    table = atlas.table()
    folder = out / "datasets" / "brain-regions"
    write(folder, {"brain_regions.csv": table, "README.md": REGIONS_README.format(count=len(table))})
    card(
        folder,
        name="Brain regions",
        description=f"Real: the {len(table)} regions of the mouse brain that neurons are counted in, from the Allen Mouse Brain Common Coordinate Framework (CCFv3): each one's acronym, name, the part of the brain it belongs to, and its volume. Join it to the spots on region.",
        message="The regions of the Allen CCFv3, with their volumes",
    )
    return table


REGIONS_README = """# Brain regions

The {count} regions of the mouse brain that neurons are counted in here: the 316 "summary structures" of the
Allen Mouse Brain Common Coordinate Framework (CCFv3), fibre tracts among them, and two more so that every
part of the brain has a place: the ventricles, and `root` for the rest.

This is real data, read from the Allen Institute's API and its annotation of the atlas at 100 um. Allen
Institute for Brain Science (2011). Allen Reference Atlas - Mouse Brain [brain atlas]. Available from
atlas.brain-map.org. Wang Q, Ding SL, Li Y, et al. The Allen Mouse Brain Common Coordinate Framework: A 3D
Reference Atlas. Cell 2020;181(4):936-953.e20. doi:10.1016/j.cell.2020.04.007. The Institute's terms of use
allow research and other noncommercial use.

| Column | Meaning |
| --- | --- |
| region | Its acronym, such as CA1 or ENTl: the `region` of each spot |
| name | Its name |
| division, division_name | The part of the brain it belongs to, by acronym and name: Isocortex, OLF (olfactory areas), HPF (hippocampal formation), CTXsp (cortical subplate), STR (striatum), PAL (pallidum), TH (thalamus), HY (hypothalamus), MB (midbrain), P (pons), MY (medulla), CB (cerebellum), or fiber tracts and VS |
| parent_region | The acronym of the region it is a part of |
| depth | How many regions are above it in the atlas's tree |
| volume_mm3 | Its volume in both hemispheres together, counted from the 100 um annotation |
| color | The colour the atlas draws it in |
"""


def input_strengths(out: pathlib.Path) -> pd.DataFrame:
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
    folder = out / "datasets" / "published-input-strengths"
    write(folder, {"input_strengths.csv": table, "README.md": STRENGTHS_README})
    card(
        folder,
        name="Published input strengths",
        description="Real, published: how many neurons each part of the brain sends to each starter neuron of CA1 in the hippocampus (the connection strength index), as Sun et al. measured it by rabies tracing in five mice (Cell Reports 2014). To compare a traced brain's counts against.",
        message="As the paper's text gives them",
    )
    return table


STRENGTHS_README = """# Published input strengths

How strongly each source of input connects to the excitatory neurons of CA1, in the hippocampus, measured by
the rabies tracing that makes a brain's inputs glow. This is real, published data, typed in from the text of:

Sun Y, Nguyen AQ, Nguyen JP, et al. Cell-type-specific circuit connectivity of hippocampal CA1 revealed
through Cre-dependent rabies tracing. Cell Reports 2014;7(1):269-280. doi:10.1016/j.celrep.2014.02.030.

The connection strength index (CSI) is "the ratio of the number of presynaptic neurons versus the number of
starter neurons": the mean and standard error over five Camk2a-Cre:TVA mice.

| Column | Meaning |
| --- | --- |
| source | Where the presynaptic neurons are, as the paper names it: CA3, CA1, CA2, EC (entorhinal cortex), subiculum, MS-DB (medial septum and diagonal band) |
| side | `ipsilateral` or `contralateral` to the injection, or `not stated` |
| cells | Which of the source's cells, as the paper describes them |
| connection_strength_index | The mean CSI |
| standard_error | Its standard error |
| regions | The regions of the dataset Brain-regions that the source is counted in, joined by `+` |

The paper also names the amygdala, the reuniens thalamic nucleus and the raphe nucleus as weak sources,
without a number.
"""


def worked(module, examples: list, name: str) -> None:
    """Stops if a formula disagrees with an example worked by hand."""
    for row, expected_values in examples:
        said = module.predict(None, pd.DataFrame([row])).iloc[0]
        for column, value in expected_values.items():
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
            "How strongly a brain region connects to the starter neurons of a traced brain: its glowing neurons for each starter neuron (Sun et al., Cell Reports 2014). Run it on neurons counted by region, with the brain's number of starter neurons in each row.",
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
            "How densely a brain region is labelled: its neurons for each cubic millimetre of its volume. Run it on neurons counted by region, joined to the regions' volumes in Brain-regions.",
            [("neurons", "integer"), ("volume_mm3", "double")],
            [("neurons_per_mm3", "double")],
            [({"neurons": 1500, "volume_mm3": 6.289}, {"neurons_per_mm3": 238.5})],
        ),
    ]


def expected(frame: pd.DataFrame, finder: Pipeline) -> dict:
    """What applying the model to a brain's spots gives, and what was truly drawn: for the tests, and for whoever
    checks an answer of the agent's."""
    scored = frame.copy()
    scored["predicted_neuron"] = finder.predict(scored[SPOT_FEATURES])
    neurons = scored[scored["predicted_neuron"] == 1]
    by_region = neurons.groupby(["region", "region_name"]).size().sort_values(ascending=False)
    truly = frame[frame["truth"].isin(["neuron", "starter"])]
    return {
        "spots": len(frame),
        "neurons_found": len(neurons),
        "neurons_drawn": len(truly),
        "found_by_side": {side: int(count) for side, count in neurons.groupby("side").size().items()},
        "top_regions": [
            {"region": region, "region_name": name, "neurons": int(count)} for (region, name), count in by_region.head(12).items()
        ],
        "drawn_by_region": {region: int(count) for region, count in truly.groupby("region").size().sort_values(ascending=False).head(12).items()},
    }


def main() -> None:
    parser = argparse.ArgumentParser(description=__doc__, formatter_class=argparse.RawDescriptionHelpFormatter)
    parser.add_argument("--out", type=pathlib.Path, required=True, help="where the demo's files go")
    parser.add_argument("--cache", type=pathlib.Path, help="where the downloads are kept (default: <out>/downloads)")
    args = parser.parse_args()
    out = args.out.expanduser()
    # An earlier run's files go first: load.py loads every file of a folder, and every folder of datasets/ and
    # models/, so one this run no longer writes would be loaded with the rest.
    for written in ("datasets", "models", "uploads", "truth"):
        shutil.rmtree(out / written, ignore_errors=True)
    # numpy's matrix products on Apple's Accelerate warn of overflows that do not happen: what is fitted is checked
    # to be finite instead.
    np.seterr(divide="ignore", over="ignore", invalid="ignore")
    atlas = Atlas(args.cache or out / "downloads")

    brains = {brain: simulate_brain(atlas, brain) for brain in BRAINS}
    brain_spots(brains["SIM-B0039"], out)
    checked = checked_spots({brain: brains[brain] for brain in ("SIM-B0031", "SIM-B0035")}, out)
    # The file someone may bring to the chat: a fourth brain, which the lab has not loaded.
    write(out / "uploads", {"another_brain_spots.csv": brains["SIM-B0041"].drop(columns=["truth"])})
    print(", ".join(f"{len(frame):,} spots of {brain}" for brain, frame in brains.items()) + f"; {len(checked):,} checked")

    finder, metrics = neuron_finder(checked, out)
    print("neuron finder", metrics)
    print(f"{len(brain_regions(atlas, out))} brain regions, {len(input_strengths(out))} published input strengths")
    print("formulas:", ", ".join(formulas(out)))

    (out / "truth").mkdir(parents=True, exist_ok=True)
    for brain, name in (("SIM-B0039", "mouse_brain_spots"), ("SIM-B0041", "another_brain_spots")):
        found = expected(brains[brain], finder)
        (out / "truth" / f"{name}.json").write_text(json.dumps(found, indent=2) + "\n")
        top = ", ".join(f"{entry['region']} {entry['neurons']:,}" for entry in found["top_regions"][:6])
        print(f"{name}.csv ({brain}): {found['neurons_found']:,} neurons of {found['spots']:,} spots ({found['neurons_drawn']:,} drawn); {top}")
    print(f"written to {out}, the model fitted with scikit-learn {sklearn.__version__}")


if __name__ == "__main__":
    main()
