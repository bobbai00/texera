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
---
name: literature-review
description: Ground an answer in the biomedical literature with the tools from outside Texera - searching PubMed well, following citations, looking up genes, variants and proteins, and citing what a tool returned.
requires: search_pubmed
---

# Literature review

The tools from outside Texera answer from public sources. Use them when the person asks what is known or published about something, not to find their own data. Every claim you make about prior work traces to a result one of these tools returned in this conversation: never cite from memory.

## Searching PubMed

- Start from the person's question. Call `search_pubmed` with two or three different queries, one for the mechanism, one for the disease, one for the method, with `limit` 5 to 10 and `sort` `relevance`. A long answer is cut: ask for fewer results at a time when it is.
- For the state of the art, add `filters` with `publication_date_start`, such as `{"publication_date_start": "2022-01-01"}`.
- Write a query as PubMed reads it: `"CRISPR off-target" AND (detection OR prediction)`, with a term of several words in quotes.
- Where you have `get_citation_network`, call it on the one or two most relevant PubMed ids: what they cite and what cites them are the key papers of a field.
- Read the abstracts a search returns before you summarize. A title is not a finding.

## Genes, variants and proteins

Use the ones you have:

- `search_genes` with a symbol such as `BRCA1`, or a name: identifiers, aliases and summaries.
- `lookup_variant` with an rs number or `chr:pos`, and `interpret_clinical_variant` for its clinical significance.
- `search_proteins` with a protein's or a gene's name: entries, functions and domains.

## Answering

- Say where each thing you report comes from, with what identifies it: a publication as "Author et al., Journal, Year (PMID 12345678)", with its link `https://pubmed.ncbi.nlm.nih.gov/12345678/`.
- Give research ideas as a short numbered list: one sentence on the gap, one on what to do, and the papers behind it.
- Say what the literature does not settle.
- When the person wants numbers from their own data, do not guess them: load the `texera-workflows` skill, and build and execute a workflow on their dataset.
