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
"""Friedewald equation: LDL cholesterol from a fasting lipid panel, without measuring it.

Friedewald WT, Levy RI, Fredrickson DS. Estimation of the concentration of low-density lipoprotein
cholesterol in plasma, without use of the preparative ultracentrifuge. Clin Chem
1972;18(6):499-502.

    LDL = total cholesterol - HDL - triglycerides / 5
    non-HDL = total cholesterol - HDL

all in mg/dL. The equation does not hold at triglycerides of 400 mg/dL or more, and LDL is left
empty there.
"""

import pandas as pd


def load(directory):
    return None


def predict(model, frame):
    total = frame["total_cholesterol_mg_dl"].astype(float)
    hdl = frame["hdl_mg_dl"].astype(float)
    triglycerides = frame["triglycerides_mg_dl"].astype(float)
    return pd.DataFrame(
        {
            "ldl_mg_dl": (total - hdl - triglycerides / 5).where(triglycerides < 400).round(0),
            "non_hdl_mg_dl": (total - hdl).round(0),
        }
    )
