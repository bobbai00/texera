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

A lab that scans whole mouse brains keeps its data and its model in Texera, and two of its people work with the
agent on one workflow. It follows the use case of Ding et al.,
[Brain image data processing using collaborative data workflows on Texera](https://doi.org/10.3389/fncir.2024.1398884)
(Frontiers in Neural Circuits, 2024), and adds a small machine-learning step to it.

## What this is about

1. **The question.** Which parts of a mouse brain send signals to CA1, a spot in the hippocampus? A virus was injected
   into CA1, and it made every neuron that sends signals there glow red. Count the red neurons in each brain region,
   and you have the answer.
2. **The catch.** A scan of the brain found 21,715 bright spots, and most of them are not neurons: glowing dust,
   stretches of blood vessel, the seams between the microscope's tiles, the edge of the tissue. The lab's model tells
   the neurons apart, from each spot's size, shape and colour.
3. **The story.** Bob asks the agent which models and data are related to brain imaging. The agent searches for them,
   Bob picks the spots and the model, and asks how many neurons there are and where. The agent builds the workflow
   that answers it, on the canvas. Bob shares it with Alice, who joins him in the same workflow and the same chat, and
   asks for a chart.

## What the lab has

As `prepare.py` makes it and `load.py` loads it, all of it Bob's, and Alice may read it:

| Kind | Name | What it is |
| --- | --- | --- |
| Dataset | `Mouse-brain-spots` | The 21,715 bright spots of the brain to study: its brain region, where it is, and its size, shape and colour |
| Dataset | `Checked-spots` | 10,000 spots of two other brains, each checked by eye: a neuron, or which kind of junk. The model learned from them |
| Model | `Neuron-finder` | Whether a spot is a neuron, from its size, shape and colour. On a brain it never saw, it finds 95% of the neurons, and 97% of what it calls a neuron is one |
| A file to bring | `uploads/another_brain_spots.csv` | The spots of one more brain. It is not loaded: someone can bring it to the chat |

Names in Texera have letters, digits, `-` and `_` only, so "Mouse brain spots" is `Mouse-brain-spots`.

The lab has three saved workflows too (`workflows/`), none of which counts the neurons of the brain the demo asks
about: **Spots by brain region** (every spot, neurons and junk together), **Checked spots by kind**, and **Neuron
finder on the checked spots** (how often the model agrees with the person who checked them).

## What is real, and what is simulated

The images of the paper's brains are not public, and no cell of them has been counted in public. So:

| Part | Where it comes from |
| --- | --- |
| The brain regions: 318 of them, and where each one is | Real. The Allen Mouse Brain Common Coordinate Framework (CCFv3), downloaded from the Allen Institute when `prepare.py` runs |
| How many neurons each region sends to CA1 | Real, published. The connection strengths that Sun et al. measured in five mice by the same tracing (Cell Reports 2014), typed in from the paper's text |
| Every brain, named `SIM-B00xx` | Simulated by `prepare.py`. Neurons are placed inside the real atlas, as many in each region as the published strengths give, among the junk. Their sizes, shapes and colours are drawn from distributions chosen in the script |
| Which spots are neurons, in `Checked-spots` | What the simulation drew, standing in for a person's checking |

Nothing found in these tables is a finding about a mouse. When the demo's count agrees with the published one, that
shows the workflow recovers what was put in, not that an experiment was repeated.

## Set it up

The model is fitted with scikit-learn. A saved model loads only under the versions that saved it, so the packages are
pinned to what the Scikit-learn environment that comes with Texera holds (`amber/requirements.txt`, Default's, and
`amber/environments/scikit-learn.txt`), where Neuron-finder's workflow executes its Python: `load.py` gives its UDF
that environment. To prepare it, the virtual environment of the diabetes demo serves, if it is there.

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
Then load the demo into a running stack, such as the React app's end-to-end stack (`frontend-react/README.md`). It
needs only the standard library, and it is safe to run twice.

```bash
python3 load.py --data ~/texera-brain-imaging --gw http://127.0.0.1:18080
```

`load.py` registers bob and alice (passwords `bob-password` and `alice-password`), lets them in as the administrator
where the deployment is invite-only, makes each dataset and the model with all its files in one version, gives alice
read access to each, and gives each of the two a computing unit and a warehouse where the deployment has them to give:
the one engine on a single-node stack, a pod of the smallest size on Kubernetes. They are the people of the diabetes
demo too: on a stack with both, each also reads the other's data and models, and the agent's search tells them apart.

The agent needs a model: start the stack with `ANTHROPIC_API_KEY` set.

### How a workflow file names its data

Each file of `workflows/` holds a workflow's name, its description and its content, as `WorkflowContent` in
`api/workflow.tsp` has it: the versions of datasets and models it reads, its operations, the result each operation
makes, and what each operation reads. A deployment gives a dataset or a model and each of its versions an id when it
makes them, so a file writes a version's ids by the resource's kind and name, and `load.py` fills them in with numbers,
which replace the quotes too:

| In the file | Loaded as |
| --- | --- |
| `"rid": "{{rid:dataset:<name>}}"` (or `model`) | the id of bob's dataset (or model) of that name, its `did` (or `mid`) |
| `"vno": "{{vno:dataset:<name>}}"` (or `model`) | the number of its newest version |
| `"environment": "{{environment:<key>}}"` | the id of the environment of that key that comes with Texera: Neuron-finder's UDF names `scikit-learn` |

A scan reads one file of the version, through a read into its `setting:fileName` whose `file` is the file's path in
the version: in **Neuron finder on the checked spots**, `checked_spots.csv` of `Checked-spots`, and `model.joblib` of
the model `Neuron-finder`.

## The demo

### Part 1: ask, pick, build (Bob)

1. Sign in to the React app as bob (`http://127.0.0.1:18080/alpha/`). The app opens on a chat with the agent.
2. Ask: *"Which models and data are related to brain imaging?"* The agent searches the datasets and the models Bob may
   read, and the ones it finds come back as cards: Mouse-brain-spots, Checked-spots and Neuron-finder.
3. Press **+** on **Mouse-brain-spots** and on **Neuron-finder**: each card is marked and stands above the message box.
   Ask: *"Use this model to find the real neurons among these spots. How many are there, and which brain region has
   the most?"*
4. The agent starts a workflow, and the page moves to it: the canvas takes the page, and the chat moves to the right.
   Each operation arrives as the agent adds it, after the version of the dataset or the model it reads, with the
   result it makes after it.
5. It answers: 5,909 of the 21,715 spots are neurons, and CA3, the next part of the hippocampus, has the most of them,
   3,075. Then come CA1 itself, with 1,852, and the subiculum, with 257.

### Part 2: together (a second browser, signed in as alice)

6. Bob shares the chat, and nothing else: in the chat's header he presses **Share**, enters alice's email,
   `alice@example.com`, and chooses **Can edit**. The dialog says that the workflow the chat made goes with it.
7. In Alice's browser the chat is among her **Chats** in the sidebar, marked as Bob's, and the workflow it made is
   among her **Workflows**, marked as shared with her through the chat. She opens the workflow: the chat is there as
   Bob left it, his messages under his name, with the cards. Each sees the other in the toolbar, and the other's
   pointer on the canvas.
8. Alice asks: *"Show the ten regions with the most neurons as a bar chart."* Bob sees her words under her name, and
   that the agent is answering her. The chart's operations arrive on both canvases, and the answer on both screens.
9. Alice presses **Execute** to execute the whole workflow herself, on her computing unit, and clicks
   the result of the chart's operation on the canvas to see the chart (if it is under the chat, the canvas's fit
   button brings it into view). The canvas shows the last execution, and the
   agent's last one may stop before the chart, at the numbers it reads for its answer.
10. Alice adds an operation from the menu of operators: it appears on Bob's canvas at once.

### Part 3: a repository as a workflow (Bob)

11. In a new chat, Bob asks: *"Turn https://github.com/brainglobe/brainglobe-utils into a workflow: use its summary of
    cells by brain region on Mouse-brain-spots, with the region volumes in Brain-regions."* The agent adds the
    repository as an external resource, pinned at its current commit (its card shows in the chat), reads
    `brainglobe_utils/brainmapper/analysis.py`, and builds the workflow: a count of the cells by region and side
    (`count_points_per_brain_region`), the two sides on one row with a total (`combine_df_hemispheres`), and the
    cells per mm³ with the regions' volumes (`calculate_densities`). It says what it adapted: the repository
    divides each side by that side's own volume, which the demo's regions do not have.
12. On the canvas, brainglobe-utils, at the commit Texera refers to, stands before the operations made of its code,
    with a line into each. A click opens the repository's page at that commit.
13. Bob right-clicks the operation that computes the densities and chooses **Ask the agent about this**, and says:
    *"Also give each side's density, taking half of the region's volume for each side."* The agent changes that
    operation, executes it again and says what changed. It changes an operation before it only when the change needs
    it, and then says which; it never changes one after it.

A model's page, opened from **Models** or from its version on the canvas, is the React app's own: its versions, files
and README.

### Part 4: lineage (Bob)

14. In the editor's toolbar, **Lineage** (the fork) opens the workflow's lineage. On the left, the datasets it reads
    and brainglobe-utils, with the functions its operations were made from. In the middle, its newest versions, with
    the earlier ones folded into one row that opens them. Each execution stands off the version it executed, with the
    unit it executed on, and on the right are the results each kept. **Resources** shows one box for each resource.
15. On Mouse-brain-spots' page, **Lineage** shows only what came of it: the workflows that read it, the one Bob just
    made among them, their executions, and the results made from it. What else those workflows read is on their own
    lineage. A model and a repository have the same button.
16. Back in the editor, the chat beside the canvas maximizes with the button in its header, to read it at the chat
    page's width, and the same button or Escape puts it back.

### More to try

In the start page's chat, press the paperclip and choose `~/texera-brain-imaging/uploads/another_brain_spots.csv`:
*"Which of our models fits this file? Use it to count the neurons in each brain region."* The file becomes a dataset of
Bob's. The agent picks `Neuron-finder`, finds 4,624 neurons among the 17,103 spots, and counts CA3 first, with 2,757.

## Run it as a test

`frontend-react/e2e/ai/brain-imaging-demo.spec.ts` runs parts 1 and 2 through the real model, in two browsers. It skips
itself where the demo is not loaded or there is no model key. From `frontend-react/`:

```bash
ANTHROPIC_API_KEY=<key> corepack yarn playwright test --project=brain-imaging-demo --no-deps
```

## How the data is made

`prepare.py` is the whole pipeline, and its comments say what each number is. In short:

1. **The atlas.** The CCFv3 annotation at 100 um says which structure each voxel belongs to. Cells are counted by the
   316 structures the Allen Institute summarizes by, and two more so that every voxel has a place.
2. **Where the virus started.** 320 starter cells in CA1 of the right hemisphere, around an injection 1.94 mm behind
   bregma and 1.5 mm from the midline.
3. **The neurons.** For each source of input the paper of Sun et al. gives a connection strength: neurons for each
   starter cell, mean and standard error over five mice. A brain draws its own strength around that mean, and then
   that many neurons inside the source's voxels: nearer the injection's level along the hippocampus, and on the side
   the paper says. Three things the paper does not give are assumptions of the script, marked as such: how the
   entorhinal cortex and the septum split into their parts, and a strength for the three sources the paper calls weak
   without a number.
4. **The junk** is drawn 2.6 for each cell: dust and vessels anywhere in the brain, seams on the tile grid, and edges on
   the brain's surface.
5. **What is measured of a spot** (its size, shape, brightness in four colours, contrast, and distance to a tile seam)
   is drawn by what the spot is. A neuron is red; dust glows in every colour; a vessel is long. Some of each kind look
   like another, so the model is not perfect.

`truth/mouse_brain_spots.json` and `truth/another_brain_spots.json`, which are not loaded, hold what the model finds in
each brain and what was drawn: for whoever checks an answer of the agent's.

## What this demo is not

1. It processes no images. The paper's workflows do that, on images that are not public.
2. Its model is a small one on measured features. A pipeline on real brains classifies the images with a deep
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
