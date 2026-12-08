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
"""Body mass index, and the weight class the World Health Organization gives an adult by it.

World Health Organization. Obesity: preventing and managing the global epidemic. Report of a WHO
consultation. WHO Technical Report Series 894. Geneva: WHO; 2000.

    BMI = weight / height^2

with weight in kg and height in m: under 18.5 underweight, 18.5 to under 25 normal weight, 25 to
under 30 overweight, 30 or more obese.
"""

import numpy as np
import pandas as pd


def load(directory):
    return None


def predict(model, frame):
    height = frame["height_cm"].astype(float) / 100
    bmi = (frame["weight_kg"].astype(float) / height**2).where(height > 0)
    weight_class = pd.cut(
        bmi,
        [0, 18.5, 25, 30, np.inf],
        right=False,
        labels=["underweight", "normal weight", "overweight", "obese"],
    )
    return pd.DataFrame({"bmi": bmi.round(1), "weight_class": weight_class.astype(object)})
