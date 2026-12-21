#!/usr/bin/env bash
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

# Times small writes on one S3 endpoint: 30 PUTs of 16 KiB, then 15 multipart uploads of one
# 16 KiB part (create, upload part, complete). Prints the median of each in ms.
# Usage: durability.sh <base-url> <label>
set -u
S=/tmp/claude-1000/-home-bob-Desktop-projects-texera--claude-worktrees-on-main-26da56/0da62d72-6636-4f36-b93e-d163b83ab17c/scratchpad
base=$1; label=$2
A=(--aws-sigv4 aws:amz:us-west-2:s3 --user texera_rustfs:password)
blob=$S/swfs/16k.bin; [ -f "$blob" ] || head -c 16384 /dev/urandom > "$blob"
tmp=$S/swfs/durability-$label; mkdir -p "$tmp"; : > $tmp/put; : > $tmp/create; : > $tmp/part; : > $tmp/complete
median() { sort -n "$1" | awk '{a[NR]=$1} END {printf "%.2f", a[int((NR+1)/2)]*1000}'; }
curl -s -o /dev/null "${A[@]}" -X PUT "$base/durability"
for i in $(seq 1 30); do
  curl -s -o /dev/null -w '%{time_total}\n' "${A[@]}" -X PUT --data-binary @"$blob" "$base/durability/put-$i" >> $tmp/put
done
failures=0
for i in $(seq 1 15); do
  resp=$(curl -s "${A[@]}" -X POST -w '\nTIME %{time_total}' "$base/durability/mp-$i?uploads")
  sed -n 's/^TIME //p' <<<"$resp" >> $tmp/create
  id=$(sed -n 's:.*<UploadId>\([^<]*\)</UploadId>.*:\1:p' <<<"$resp")
  hdr=$(curl -s "${A[@]}" -X PUT --data-binary @"$blob" -D - -o /dev/null -w 'TIME %{time_total}\n' \
    "$base/durability/mp-$i?partNumber=1&uploadId=$id" | tr -d '\r')
  sed -n 's/^TIME //p' <<<"$hdr" >> $tmp/part
  etag=$(sed -n 's/^[Ee][Tt][Aa][Gg]: *//p' <<<"$hdr")
  body="<CompleteMultipartUpload><Part><PartNumber>1</PartNumber><ETag>$etag</ETag></Part></CompleteMultipartUpload>"
  out=$(curl -s "${A[@]}" -X POST -H 'Content-Type: application/xml' --data-binary "$body" -o /dev/null \
    -w '%{http_code} %{time_total}' "$base/durability/mp-$i?uploadId=$id")
  echo "${out#* }" >> $tmp/complete
  size=$(curl -s "${A[@]}" -o /dev/null -w '%{size_download}' "$base/durability/mp-$i")
  [ "${out%% *}" = 200 ] && [ "$size" = 16384 ] || failures=$((failures+1))
done
printf '%-16s put %7s | create %7s | upload part %7s | complete %7s | failed uploads %d\n' \
  "$label" "$(median $tmp/put)" "$(median $tmp/create)" "$(median $tmp/part)" "$(median $tmp/complete)" "$failures"
