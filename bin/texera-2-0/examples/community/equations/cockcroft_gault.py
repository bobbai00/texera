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
"""Cockcroft-Gault equation: creatinine clearance, as drug doses are adjusted by.

Cockcroft DW, Gault MH. Prediction of creatinine clearance from serum creatinine. Nephron
1976;16(1):31-41.

    CrCl (mL/min) = (140 - age) * weight / (72 * Scr), times 0.85 for women

with weight in kg and serum creatinine (Scr) in mg/dL. For adults.
"""

import numpy as np
import pandas as pd


def load(directory):
    return None


def predict(model, frame):
    sex = frame["sex"].str.lower().str[0]
    age = frame["age_years"].astype(float)
    weight = frame["weight_kg"].astype(float)
    creatinine = frame["creatinine_mg_dl"].astype(float)
    clearance = (140 - age) * weight / (72 * creatinine) * np.where(sex == "f", 0.85, 1.0)
    return pd.DataFrame(
        {"creatinine_clearance_ml_min": clearance.where(sex.isin(["f", "m"]) & (creatinine > 0)).round(0)}
    )
