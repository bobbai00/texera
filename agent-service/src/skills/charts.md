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
name: charts
description: Draw a chart of a result - prepare the rows a chart is to show, fill in a chart's columns (a bar chart's bars and their heights), and check that the chart was drawn.
---

# Charts

A chart is an operation: one of a visualization type, such as `BarChart`, `PieChart` or `LineChart` in `list_operator_types`, reads a table into its input port, and its result is the chart, drawn from every row it gets. Make it read the result of the operations that make the table to show. Read its settings with `get_operator_schema` before you fill them in: each names columns of what it reads by their attribute names, exactly as they are.

## Prepare the rows first

A chart shows all the rows it gets, in the order it gets them. Give it the rows the person asked about: aggregate, sort and limit before the chart. For "the ten regions with the most neurons", that is an Aggregate that counts the neurons of each region, a Sort on the count, highest first, and a Limit of 10, and then the chart.

## A bar chart

`BarChart` draws one bar for each row of its input:

- `fields` is the column whose values name the bars: the categories, such as the region.
- `value` is the column of numbers that sets each bar's height, such as the count.
- They are two different columns. With the same column in both, the chart is not drawn.
- `categoryColumn` is optional and colours the bars by another column; `horizontalOrientation` lays the bars on their side, which suits long names.

## Check that it was drawn

A chart that cannot be drawn still completes. Its result then says why instead of being a chart, as in `<chart not drawn: Bar chart is not available. Reason is: Fields should not have the same value.>`. After a chart executes, read its result: when it says the chart was not drawn, change what the reason names with `edit_workflow`, and look at the result again. A drawn chart's result shows as `<skipped: visualization content>`: the chart itself is for the person to look at. Tell them in a sentence what it shows, such as its highest and lowest bars, from the numbers of the table the chart was drawn from.
