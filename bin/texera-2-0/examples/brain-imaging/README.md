<!--
  ~ Licensed to the Apache Software Foundation (ASF) under one
  ~ or more contributor license agreements.  See the NOTICE file
  ~ distributed with this work for additional information
  ~ regarding copyright ownership.  The ASF licenses this file
  ~ to you under the Apache License, Version 2.0 (the
  ~ "License"); you may not use this file except in compliance
  ~ with the License.  You may obtain a copy of the License at
  ~
  ~   http://www.apache.org/licenses/LICENSE-2.0
  ~
  ~ Unless required by applicable law or agreed to in writing,
  ~ software distributed under the License is distributed on an
  ~ "AS IS" BASIS, WITHOUT WARRANTIES OR CONDITIONS OF ANY
  ~ KIND, either express or implied.  See the License for the
  ~ specific language governing permissions and limitations
  ~ under the License.
-->

# A neural-circuit lab: the brain-imaging demo

This is the demo of the working branch in neuroscience: a lab that images whole mouse brains keeps its data and its
models in Texera, and two of its people work with the agent on one workflow. It follows the use case of Ding et al.,
[Brain image data processing using collaborative data workflows on Texera](https://doi.org/10.3389/fncir.2024.1398884)
(Frontiers in Neural Circuits, 2024), and adds a small machine-learning step to it.

## What this is about

1. **The paper.** A TissueCyte microscope images a mouse brain by serial two-photon tomography: 280 coronal sections
   50 um apart, each as 11 x 14 tiles in four colour channels. The paper's workflows normalize the tiles' brightness,
   correct the lens's distortion, stitch the tiles into sections and stack the sections into a 3D brain. It names what
   that brain is for: registration to the Allen atlas, and counting cells.
2. **The brain.** The paper's brain B0039 was traced from dorsal CA1 of the hippocampus with a rabies virus that
   crosses one synapse backwards. Every neuron that sends input to the injected cells turns red. Counting the red
   neurons by brain region gives the map of CA1's inputs.
3. **The machine-learning step.** A detector finds candidates in the red channel, and most of them are not neurons:
   autofluorescent debris, stretches of blood vessel, the seams between tiles, the rim of the tissue. A classifier
   tells the neurons apart, from what is measured of each candidate. Then the neurons are counted in each region of
   the atlas.
4. **The story.** A neuroscientist looks at a dataset the lab keeps, asks the agent which model fits it, has the agent
   apply the model and count, and reads the map on the canvas. She shares the workflow with a data scientist, who
   joins her in the same workflow and the same chat.
5. **The team** is two people: Nora, a neuroscientist, who owns everything, and Dan, a data scientist, who may read it.

## What is real, and what is simulated

The raw images of the paper's brains are not public, and no cell of them has been counted in public. So:

| Part | Where it comes from |
| --- | --- |
| The atlas: 318 brain structures, their volumes, and where each one is | Real. The Allen Mouse Brain Common Coordinate Framework (CCFv3), downloaded from the Allen Institute when `prepare.py` runs |
| How strongly each region connects to CA1 | Real, published. The connection strength indices that Sun et al. measured in five mice by the same rabies tracing (Cell Reports 2014), typed in from the paper's text |
| The acquisition: 280 sections, 11 x 14 tiles, four channels, 1,017 um steps | The paper's numbers |
| Every brain, named `SIM-B00xx` | Simulated by `prepare.py`. Cells are placed inside the real atlas, as many in each region as the published strengths give for the brain's number of starter cells, among artifacts. Their sizes, shapes and brightness are drawn from distributions chosen in the script |
| The labels the models were fitted on | What the simulation drew, standing in for a neuroscientist's |

Nothing found in these tables is a finding about a mouse. When the demo's map of inputs agrees with the published
one, that shows the pipeline recovers what was put in, not that an experiment was repeated.

## What the team has

As `prepare.py` makes it and `load.py` loads it:

| Kind | What |
| --- | --- |
| 7 datasets | `Allen-CCF-brain-regions` (real), `CA1-input-strengths-Sun-2014` (real, published), `SIM-B0039-cell-candidates` (21,715 candidates of the brain to analyze), `Annotated-cell-candidates` (10,000 labelled candidates of two other brains), `SIM-B0039-tile-features` (the 43,120 tiles before stitching), `SIM-B0039-sections`, `Annotated-tiles` |
| 3 fitted models | scikit-learn pipelines saved with joblib, each with a README and a `contract.json` that names the columns it reads and adds: `Labeled-neuron-classifier` (neuron or artifact), `Starter-cell-classifier` (starter cell or input neuron), `Tile-quality-classifier` (tissue, empty, out of focus, or a bubble) |
| 2 formulas | `Connection-strength-index` (a region's neurons for each starter cell, Sun et al. 2014) and `Neuron-density` (neurons for each cubic millimetre), each as a Python file |
| 2 workflows | `SIM-B0039 input map` (the map of inputs, a plot of the neurons from the front, and the connection strengths beside the published ones) and `SIM-B0039 tile quality`: as the agent built them in the chats below, ready to open and execute |
| A file to bring | `uploads/SIM-B0041_cell_candidates.csv`: the candidates of one more brain. It is not loaded: someone can attach it to the chat |

Names in Texera have letters, digits, `-` and `_` only, so "Labeled neuron classifier" is
`Labeled-neuron-classifier`.

## Set it up

The models are fitted with scikit-learn. A saved model loads only under the versions that saved it, so the packages
are pinned to what a computing unit runs (`amber/requirements.txt` and `amber/operator-requirements.txt`). The
environment of the diabetes demo serves, if it is there.

```bash
uv venv ~/texera-brain-prep
```

```bash
VIRTUAL_ENV=~/texera-brain-prep uv pip install numpy==2.1.0 pandas==2.2.3 scikit-learn==1.7.2 joblib
```

```bash
~/texera-brain-prep/bin/python prepare.py --out ~/texera-brain-imaging
```

`prepare.py` downloads three files of the atlas from the Allen Institute (1 MB in all), and takes about ten seconds.
Then load the project into a running stack, such as the React app's end-to-end stack (`frontend-react/README.md`). It
needs only the standard library, and it is safe to run twice.

```bash
python3 load.py --data ~/texera-brain-imaging --gw http://127.0.0.1:18080
```

`load.py` registers nora and dan (passwords `nora-password` and `dan-password`), lets them in as the administrator
where the deployment is invite-only, makes each dataset and model with all its files in one version, gives dan read
access to each, makes the two workflows, and gives each of the two a computing unit and a warehouse where the
deployment has them to give.

The agent needs a model: start the stack with `ANTHROPIC_API_KEY` set.

## The demo

Sign in to the React app as nora (`http://127.0.0.1:18080/alpha/`).

### Part 1: check a dataset, ask, pick, analyze (nora)

1. Open **Datasets**, then **SIM-B0039-cell-candidates**. Its page says what it is, and shows the first rows of its
   file: where each candidate is in the atlas, its region, and what was measured of it.
2. Make a workflow and open it. The canvas is empty, and the **Agent** panel is docked on the right.
3. Ask: *"What data do we have on brain SIM-B0039, and which of our models tells its labeled neurons from
   artifacts?"* The brain's three datasets come back as cards, and so does the model, with how well it does.
4. Press **+** on **SIM-B0039-cell-candidates** and on **Labeled-neuron-classifier**: each card is marked and stands
   above the message box. Say: *"Apply this model to these candidates and count the neurons in each brain region.
   Which regions send the most input to CA1?"*
5. Watch the canvas. The agent is among the people on the workflow, and the canvas follows it: each operator arrives
   as it adds it, with the dataset or the model it reads as a chip above it, and each execution's rows under it.
6. It answers with the regions and their counts: CA3 first, then CA1 itself, the subiculum, the medial septum and
   the entorhinal cortex. Click a result chip under an operator to see its rows in the **Execution** panel.

### Part 2: together (a second browser, signed in as dan)

7. Nora opens **Workflows**, and in the workflow's menu chooses **Share**: dan's email, `dan@example.com`, with
   **Can edit**.
8. Dan opens the workflow from his own list. The chat is there as nora left it, her messages under her name, with the
   cards. Each sees the other in the toolbar, and the other's pointer on the canvas.
9. Dan asks: *"Plot where those neurons are, seen from the front of the brain, with the top of the brain up."* Nora
   sees his words under his name, and that the agent is answering him. The operators it adds arrive on both
   canvases, and its answer on both screens.
10. Dan clicks **Visualization** under the plot's operator, and drags the top edge of the **Execution** panel up to
    see all of it: the hippocampus of both sides, with the injected side in one colour. The agent executed for dan, on
    dan's computing unit. Opened again later, the workflow shows each of the two their own last execution, so nora
    executes it herself to see the plot again.
11. Dan adds an operator from the menu: it appears on nora's canvas at once.

### More to try

In the same chat, after the map:

- *"Work out each region's connection strength index: count the starter cells with our starter-cell model, and
  compare the indices with what Sun et al. published."* The agent counts the starter cells with
  `Starter-cell-classifier` (294), divides as the formula of `Connection-strength-index` says, and sets its indices
  beside those of `CA1-input-strengths-Sun-2014`: 7.15 against the published 7.23 for CA3 on the injected side.
- *"How does that compare with what has been published on the inputs of CA1? Cite what you find."* It searches PubMed
  and cites what it found, the paper of Sun et al. among it, and says that the agreement is built into a simulated
  brain.

On a workflow of their own:

- With `Tile-quality-classifier` and `SIM-B0039-tile-features` picked from the agent's cards: *"Check the tiles of
  SIM-B0039 with this model: how many are empty, and which sections have tiles out of focus?"* It finds 29,965 empty
  tiles of the 43,120, and 118 out of focus, 77 of them in sections 143 to 145.
- Press the paperclip and choose `~/texera-brain-imaging/uploads/SIM-B0041_cell_candidates.csv`: *"Which of our
  models fits this file? Run it and count the neurons by region."* The file becomes a dataset of nora's. The agent
  picks `Labeled-neuron-classifier`, keeps 4,624 of the 17,103 candidates as neurons, and counts CA3 first, with
  2,757.

## Run it as a test

`frontend-react/e2e/ai/brain-imaging-demo.spec.ts` runs parts 1 and 2 through the real model, in two browsers. It
skips itself where the project is not loaded or there is no model key, and takes about ten minutes. From
`frontend-react/`:

```bash
ANTHROPIC_API_KEY=<key> corepack yarn playwright test --project=brain-imaging-demo --no-deps
```

## How the data is made

`prepare.py` is the whole pipeline, and its comments say what each number is. In short:

1. **The atlas.** The CCFv3 annotation at 100 um says which structure each voxel belongs to. Cells are counted by
   the 316 structures the Allen Institute summarizes by, and two more so that every voxel has a place.
2. **Starter cells** are drawn in dorsal CA1 of the right hemisphere, around an injection 1.94 mm behind bregma and
   1.5 mm from the midline. `SIM-B0039` has 320.
3. **Input neurons.** For each source the paper of Sun et al. gives a connection strength index, mean and standard
   error over five mice. A brain draws its own strength for each source around that mean, and then that many neurons
   for each starter cell, inside the source's voxels: nearer the injection's level along the hippocampus, and on the
   side the paper says. Three things the paper does not give are assumptions of the script, marked as such: how the
   entorhinal cortex splits into its lateral and medial parts, how the septum splits into its two nuclei, and a
   strength for the three sources the paper calls weak without a number.
4. **Artifacts** are drawn 2.6 for each cell: autofluorescence and vessels anywhere in the brain, seam artifacts on
   the seams of the tile grid, and edge artifacts on the brain's surface.
5. **What is measured of a candidate** (its diameter, circularity, brightness in four channels, contrast, and
   distance to a tile seam) is drawn by what the candidate is. A neuron is red; a starter cell is green too; debris
   glows in every channel; a vessel is long. Some of each kind look like another, so the classifier is not perfect:
   on a brain it never saw it finds 95% of the neurons, and 97% of what it calls a neuron is one.
6. **Tiles** follow the paper's grid. A tile's brightness follows how much of it is tissue in the atlas at that
   section, and how many labelled cells it holds. Three sections in a row drift out of focus.

`truth/SIM-B0039.json`, which is not loaded, holds what the models find in the brain and what was drawn: for the test,
and for whoever checks an answer of the agent's.

## What this demo is not

1. It processes no images. The paper's workflows do that, on images that are not public.
2. Its classifier is a small model on measured features. A pipeline on real brains classifies image cubes with a deep
   network, as the cell counting of Tyson et al. does.
3. It has been checked only on simulated brains.

## Sources

- Ding Y, Huang Y, Gao P, et al. Brain image data processing using collaborative data workflows on Texera. Frontiers
  in Neural Circuits 2024;18:1398884. doi:10.3389/fncir.2024.1398884.
- Sun Y, Nguyen AQ, Nguyen JP, et al. Cell-type-specific circuit connectivity of hippocampal CA1 revealed through
  Cre-dependent rabies tracing. Cell Reports 2014;7(1):269-280. doi:10.1016/j.celrep.2014.02.030.
- Allen Institute for Brain Science (2011). Allen Reference Atlas - Mouse Brain [brain atlas]. Available from
  atlas.brain-map.org. The Institute's terms of use allow research and other noncommercial use.
- Wang Q, Ding SL, Li Y, et al. The Allen Mouse Brain Common Coordinate Framework: A 3D Reference Atlas. Cell
  2020;181(4):936-953.e20. doi:10.1016/j.cell.2020.04.007.
- Tyson AL, Rousseau CV, Niedworok CJ, et al. A deep learning algorithm for 3D cell detection in whole mouse brain
  image datasets. PLoS Computational Biology 2021;17(5):e1009074. doi:10.1371/journal.pcbi.1009074.
