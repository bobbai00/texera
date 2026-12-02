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

# A brain-imaging lab: the demo

A lab that scans whole mouse brains keeps its data and its model in Texera, and two of its people
work with the agent on one workflow. It follows the use case of Ding et al.,
[Brain image data processing using collaborative data workflows on Texera](https://doi.org/10.3389/fncir.2024.1398884)
(Frontiers in Neural Circuits, 2024), and adds a small machine-learning step to it.

## What this is about

1. **The question.** Which parts of a mouse brain send signals to CA1, a spot in the hippocampus?
   A virus was injected into CA1, and it made every neuron that sends signals there glow red.
   Count the red neurons in each brain region, and you have the answer.
2. **The catch.** A scan of the brain found 21,715 bright spots, and most of them are not
   neurons: glowing dust, stretches of blood vessel, the seams between the microscope's tiles, the
   edge of the tissue. The lab's model tells the neurons apart, from each spot's size, shape and
   colour.
3. **The story.** Bob asks the agent which of the lab's data and models are related to brain
   imaging, picks the spots and the model, and asks how many neurons there are and where. The
   agent builds the workflow that answers it. Bob shares the chat with Alice, who joins him in it,
   asks for a chart, and edits the workflow with him.

## What the lab has

As `prepare.py` makes it and `load.py` loads it, in Bob's project "Brain imaging lab", with Alice
on its team:

| Kind | Name | What it is |
| --- | --- | --- |
| Dataset | `Mouse-brain-spots` | The 21,715 bright spots of the brain to study: its brain region, where it is, and its size, shape and colour |
| Dataset | `Checked-spots` | 10,000 spots of two other brains, each checked by eye: a neuron, or which kind of junk. The model learned from them |
| Dataset | `Brain-regions` | The 318 regions of the Allen Mouse Brain Common Coordinate Framework that neurons are counted in, with their volumes (real) |
| Dataset | `Published-input-strengths` | How many neurons each part of the brain sends to each starter neuron of CA1, as Sun et al. measured it (Cell Reports 2014, real) |
| Model | `Neuron-finder` | Whether a spot is a neuron, from its size, shape and colour. On a brain it never saw, it finds 95% of the neurons, and 97% of what it calls a neuron is one |
| Model | `Neuron-density` | A formula: a region's neurons for each cubic millimetre of its volume, from the counts joined to Brain-regions |
| Model | `Connection-strength-index` | A formula: a region's neurons for each starter neuron of the traced brain (Sun et al. 2014) |
| Workflow | `Checked spots by kind` | The team's own: how many checked spots are neurons and how many each kind of junk |
| Workflow | `Brain regions by part of the brain` | The team's own: how many regions each part of the brain has, and their volume |
| A file to bring | `uploads/another_brain_spots.csv` | The spots of one more brain. It is not loaded: someone can bring it to the chat |

The demo uses Mouse-brain-spots and Neuron-finder; the rest makes the lab look like one that works.
The formulas are Python models (`load` and `predict`, in `equations/`), checked by `prepare.py`
against examples worked by hand.

## What is real, and what is simulated

The images of the paper's brains are not public, and no cell of them has been counted in public.
So:

| Part | Where it comes from |
| --- | --- |
| The brain regions: 318 of them, and where each one is | Real. The Allen Mouse Brain Common Coordinate Framework (CCFv3), downloaded from the Allen Institute when `prepare.py` runs |
| How many neurons each region sends to CA1 | Real, published. The connection strengths that Sun et al. measured in five mice by the same tracing (Cell Reports 2014), typed in from the paper's text |
| Every brain, named `SIM-B00xx` | Simulated by `prepare.py`. Neurons are placed inside the real atlas, as many in each region as the published strengths give, among the junk. Their sizes, shapes and colours are drawn from distributions chosen in the script |
| Which spots are neurons, in `Checked-spots` | What the simulation drew, standing in for a person's checking |

Nothing found in these tables is a finding about a mouse. When the demo's count agrees with the
published one, that shows the workflow recovers what was put in, not that an experiment was
repeated.

## Set it up

The model is fitted with scikit-learn, and a saved model loads only under the versions that saved
it, so the packages are pinned to what a computing unit runs (`amber/requirements.txt` and
`amber/operator-requirements.txt`):

```bash
uv venv ~/texera-brain-prep
```

```bash
VIRTUAL_ENV=~/texera-brain-prep uv pip install numpy==2.1.0 pandas==2.2.3 scikit-learn==1.7.2 joblib
```

```bash
~/texera-brain-prep/bin/python prepare.py --out ~/texera-prototype-brain-imaging
```

The folder is this demo's own. The newer app's version of the demo keeps its files in
`~/texera-brain-imaging`, and each `prepare.py` empties the folder it writes to.

`prepare.py` downloads three files of the atlas from the Allen Institute (1 MB in all), and takes
about ten seconds. Then load the lab into a running stack, as Bob, with Alice on its team (the
standard library is enough, and it is safe to run twice):

```bash
python3 load.py --data ~/texera-prototype-brain-imaging --gw http://localhost:28088
```

Bob then works in the lab: his first page is its chat. Alice is on the team so that the agent may
change the lab's workflow when she asks it to in Bob's chat: the agent acts as whoever asks, and a
chat shared with her opens the chat, not what it made. On a deployment with passwords of its own,
`TEXERA_PASSWORDS` gives them, as for the diabetes demo. `--look` with a brand folder, such as the
diabetes demo's `~/texera-diabetes/brand`, gives the whole deployment that look, the sign-in page
included.

## The demo

### Part 1: ask, pick, count (Bob)

1. Sign in as Bob. The app opens on the lab's chat: four cards over the message box roll through
   its datasets, models, workflows and recent chats.
2. Ask: *"Which models and data are related to brain imaging?"* In about fifteen seconds the agent
   searches the lab and answers with a card for each of its models and datasets.
3. Press **+** on **Neuron-finder** and on **Mouse-brain-spots**: each card is marked and stands
   above the message box. Ask: *"Use this model to find the real neurons among these spots. How
   many are there, and which brain region has the most?"*
4. The agent asks where the model's first run goes: pick **Public unit**, shared and ready now.
   The chat moves to the right, and the page beside it draws the work: the spots and the model,
   the workflow the agent builds, and its results.
5. In under a minute it answers: 5,909 of the 21,715 spots are neurons, and CA3, the next part of
   the hippocampus, has the most of them, 3,075, then CA1 itself with 1,852. Open the workflow's
   box to see the canvas, each result a cylinder under its operator.

### Part 2: together (a second browser, signed in as Alice)

6. Bob presses **Share** at the top of the chat, finds Alice, picks **editor** and shares.
7. Alice opens **Shared with me** and the chat: it is there as Bob left it, his messages under his
   name, with the cards and the graph.
8. Alice asks: *"Show the ten regions with the most neurons as a bar chart."* Bob sees her words
   under her name and that the agent is answering her; the answer arrives on both screens.
9. Alice opens the workflow and clicks the cylinder under the bar chart's operator: the chart
   opens, CA3 far ahead of the rest.
10. Bob opens the workflow too. Each sees the other at the top right and the other's pointer on
    the canvas. Alice presses **Add operator** and picks one: it appears on Bob's canvas at once.

### Between rehearsals

`clean.py` puts the lab back as `load.py` left it. Everything in the lab that `load.py` did not load
goes, whoever made it: the chats, the workflows and their executions. Read what would go first:

```bash
python3 clean.py --gw http://localhost:28088
```

```bash
python3 clean.py --gw http://localhost:28088 --apply
```

### More to try

In the lab's chat, attach `~/texera-prototype-brain-imaging/uploads/another_brain_spots.csv`: *"Which of our
models fits this file? Use it to count the neurons in each brain region."* The agent picks
`Neuron-finder` and counts 4,624 neurons among the 17,103 spots, CA3 first with 2,757.

## Run it as a test

`frontend-next/e2e/brain-imaging.spec.ts` runs both parts through the real model, in two browsers,
in a lab of its own that it removes afterwards (`TEXERA_BRAIN_DATA` says where the prepared files
are, `~/texera-prototype-brain-imaging` by default):

```bash
TEXERA_BASE_URL=http://localhost:28088 bunx playwright test e2e/brain-imaging.spec.ts
```

## How the data is made

`prepare.py` is the whole pipeline, and its comments say what each number is. In short:

1. **The atlas.** The CCFv3 annotation at 100 um says which structure each voxel belongs to.
   Cells are counted by the 316 structures the Allen Institute summarizes by, and two more so that
   every voxel has a place.
2. **Where the virus started.** 320 starter cells in CA1 of the right hemisphere, around an
   injection 1.94 mm behind bregma and 1.5 mm from the midline.
3. **The neurons.** For each source of input the paper of Sun et al. gives a connection strength:
   neurons for each starter cell, mean and standard error over five mice. A brain draws its own
   strength around that mean, and then that many neurons inside the source's voxels: nearer the
   injection's level along the hippocampus, and on the side the paper says. Three things the
   paper does not give are assumptions of the script, marked as such: how the entorhinal cortex
   and the septum split into their parts, and a strength for the three sources the paper calls
   weak without a number.
4. **The junk** is drawn 2.6 for each cell: dust and vessels anywhere in the brain, seams on the
   tile grid, and edges on the brain's surface.
5. **What is measured of a spot** (its size, shape, brightness in four colours, contrast, and
   distance to a tile seam) is drawn by what the spot is. A neuron is red; dust glows in every
   colour; a vessel is long. Some of each kind look like another, so the model is not perfect.

`truth/mouse_brain_spots.json` and `truth/another_brain_spots.json`, which are not loaded, hold
what the model finds in each brain and what was drawn: for whoever checks an answer of the
agent's.

## What this demo is not

1. It processes no images. The paper's workflows do that, on images that are not public.
2. Its model is a small one on measured features. A pipeline on real brains classifies the images
   with a deep network, as the cell counting of Tyson et al. does.
3. It has been checked only on simulated brains.

## Sources

- Ding Y, Huang Y, Gao P, et al. Brain image data processing using collaborative data workflows
  on Texera. Frontiers in Neural Circuits 2024;18:1398884. doi:10.3389/fncir.2024.1398884.
- Sun Y, Nguyen AQ, Nguyen JP, et al. Cell-type-specific circuit connectivity of hippocampal CA1
  revealed through Cre-dependent rabies tracing. Cell Reports 2014;7(1):269-280.
  doi:10.1016/j.celrep.2014.02.030.
- Allen Institute for Brain Science (2011). Allen Reference Atlas - Mouse Brain [brain atlas].
  Available from atlas.brain-map.org. The Institute's terms of use allow research and other
  noncommercial use.
- Wang Q, Ding SL, Li Y, et al. The Allen Mouse Brain Common Coordinate Framework: A 3D Reference
  Atlas. Cell 2020;181(4):936-953.e20. doi:10.1016/j.cell.2020.04.007.
- Tyson AL, Rousseau CV, Niedworok CJ, et al. A deep learning algorithm for 3D cell detection in
  whole mouse brain image datasets. PLoS Computational Biology 2021;17(5):e1009074.
  doi:10.1371/journal.pcbi.1009074.
