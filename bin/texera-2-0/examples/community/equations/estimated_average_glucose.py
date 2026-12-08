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
"""Estimated average glucose: an HbA1c as the glucose a meter would show, on average.

Nathan DM, Kuenen J, Borg R, Zheng H, Schoenfeld D, Heine RJ; A1c-Derived Average Glucose Study
Group. Translating the A1C assay into estimated average glucose values. Diabetes Care
2008;31(8):1473-1478.

    eAG (mg/dL) = 28.7 * HbA1c - 46.7
    eAG (mmol/L) = 1.59 * HbA1c - 2.59

with HbA1c in percent.
"""

import pandas as pd


def load(directory):
    return None


def predict(model, frame):
    hba1c = frame["hba1c_percent"].astype(float)
    return pd.DataFrame(
        {
            "eag_mg_dl": (28.7 * hba1c - 46.7).round(0),
            "eag_mmol_l": (1.59 * hba1c - 2.59).round(1),
        }
    )
