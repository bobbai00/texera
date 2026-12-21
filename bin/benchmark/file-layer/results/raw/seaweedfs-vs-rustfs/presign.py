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

"""Prints a SigV4 presigned GET URL. Usage: presign.py <endpoint> <bucket> <key> [response-content-disposition]"""
import datetime, hashlib, hmac, sys, urllib.parse
endpoint, bucket, key = sys.argv[1:4]
access, secret, region = "texera_rustfs", "password", "us-west-2"
now = datetime.datetime.now(datetime.timezone.utc)
amzdate, datestamp = now.strftime("%Y%m%dT%H%M%SZ"), now.strftime("%Y%m%d")
host = urllib.parse.urlparse(endpoint).netloc
uri = "/" + urllib.parse.quote(bucket) + "/" + urllib.parse.quote(key, safe="/~")
scope = f"{datestamp}/{region}/s3/aws4_request"
q = {"X-Amz-Algorithm": "AWS4-HMAC-SHA256", "X-Amz-Credential": f"{access}/{scope}", "X-Amz-Date": amzdate,
     "X-Amz-Expires": "600", "X-Amz-SignedHeaders": "host"}
if len(sys.argv) > 4:
    q["response-content-disposition"] = sys.argv[4]
enc = lambda s: urllib.parse.quote(s, safe="~")
cq = "&".join(f"{enc(k)}={enc(v)}" for k, v in sorted(q.items()))
creq = "\n".join(["GET", uri, cq, f"host:{host}\n", "host", "UNSIGNED-PAYLOAD"])
sts = "\n".join(["AWS4-HMAC-SHA256", amzdate, scope, hashlib.sha256(creq.encode()).hexdigest()])
k = ("AWS4" + secret).encode()
for part in (datestamp, region, "s3", "aws4_request"):
    k = hmac.new(k, part.encode(), hashlib.sha256).digest()
print(f"{endpoint}{uri}?{cq}&X-Amz-Signature={hmac.new(k, sts.encode(), hashlib.sha256).hexdigest()}")
