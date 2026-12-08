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
"""KDIGO albuminuria categories: how much albumin a kidney lets into the urine.

Kidney Disease: Improving Global Outcomes (KDIGO) CKD Work Group. KDIGO 2012 clinical practice
guideline for the evaluation and management of chronic kidney disease. Kidney Int Suppl
2013;3(1):1-150.

    A1  under 30 mg/g   normal to mildly increased
    A2  30 to 300 mg/g  moderately increased
    A3  over 300 mg/g   severely increased

from the urine albumin-to-creatinine ratio in mg/g.
"""

import numpy as np
import pandas as pd

MEANINGS = {
    "A1": "normal to mildly increased",
    "A2": "moderately increased",
    "A3": "severely increased",
}


def load(directory):
    return None


def predict(model, frame):
    ratio = frame["urine_albumin_mg_g"].astype(float)
    # 300 itself is still A2.
    category = pd.cut(
        ratio,
        [0, 30, np.nextafter(300, np.inf), np.inf],
        right=False,
        labels=list(MEANINGS),
    ).astype(object)
    return pd.DataFrame({"albuminuria_category": category, "albuminuria": category.map(MEANINGS)})
