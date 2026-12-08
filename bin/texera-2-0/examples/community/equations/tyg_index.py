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
"""TyG index: a sign of insulin resistance from two fasting blood values, with no insulin test.

Simental-Mendia LE, Rodriguez-Moran M, Guerrero-Romero F. The product of fasting glucose and
triglycerides as surrogate for identifying insulin resistance in apparently healthy subjects.
Metab Syndr Relat Disord 2008;6(4):299-304.

    TyG = ln(triglycerides * glucose / 2)

with fasting triglycerides and fasting glucose in mg/dL.
"""

import numpy as np
import pandas as pd


def load(directory):
    return None


def predict(model, frame):
    product = frame["triglycerides_mg_dl"].astype(float) * frame["fasting_glucose_mg_dl"].astype(float) / 2
    return pd.DataFrame({"tyg_index": np.log(product.where(product > 0)).round(2)})
