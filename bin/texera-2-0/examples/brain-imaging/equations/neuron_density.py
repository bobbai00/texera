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
"""Neuron density: how densely a brain region is labelled.

    neurons_per_mm3 = neurons / volume_mm3

with neurons the labelled neurons counted in the region, and volume_mm3 the region's volume, as
the dataset of the Allen CCF's brain regions gives it for both hemispheres together. A large
region holds more neurons than a small one that is labelled as densely: the density is what
compares them. It has no meaning for a region of no volume, and is left empty there.
"""

import pandas as pd


def load(directory):
    return None


def predict(model, frame):
    neurons = frame["neurons"].astype(float)
    volume = frame["volume_mm3"].astype(float)
    return pd.DataFrame({"neurons_per_mm3": (neurons / volume.where(volume > 0)).round(1)})
