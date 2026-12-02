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
"""Connection strength index: how strongly a brain region connects to the starter cells of a
rabies-traced brain.

Sun Y, Nguyen AQ, Nguyen JP, et al. Cell-type-specific circuit connectivity of hippocampal CA1
revealed through Cre-dependent rabies tracing. Cell Reports 2014;7(1):269-280.
doi:10.1016/j.celrep.2014.02.030. The index is "the ratio of the number of presynaptic neurons
versus the number of starter neurons":

    CSI = input_neurons / starter_neurons

with input_neurons the labelled neurons counted in the region, and starter_neurons the brain's
starter cells. Dividing by the starter cells makes brains with injections of different sizes
comparable. It has no meaning for a brain with no starter cell, and is left empty there.
"""

import pandas as pd


def load(directory):
    return None


def predict(model, frame):
    inputs = frame["input_neurons"].astype(float)
    starters = frame["starter_neurons"].astype(float)
    return pd.DataFrame({"connection_strength_index": (inputs / starters.where(starters > 0)).round(2)})
