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

# The object store is S3: one bucket for the files of datasets and models (lakeFS), one for the lake's
# tables (the results of executions, through Lakekeeper), one for the large binaries that executions pass
# around. Texera's services reach them with the key of one IAM user, and a computing unit, which runs
# people's code, with the key of another that reaches the large binaries only. The keys are in this
# module's state and in a Secret of the cluster.
resource "aws_s3_bucket" "store" {
  for_each      = toset(["datasets", "lake", "large-binaries", "environments"])
  bucket        = "${var.name}-${each.key}-${data.aws_caller_identity.this.account_id}"
  force_destroy = true
}

# A browser reads a dataset's file from the bucket through a link lakeFS signs.
resource "aws_s3_bucket_cors_configuration" "datasets" {
  bucket = aws_s3_bucket.store["datasets"].id
  cors_rule {
    allowed_methods = ["GET", "HEAD"]
    allowed_origins = [local.public_url]
    allowed_headers = ["*"]
    expose_headers  = ["ETag", "Content-Length", "Content-Type", "Content-Disposition"]
    max_age_seconds = 3600
  }
}

data "aws_iam_policy_document" "services" {
  statement {
    actions   = ["s3:GetObject", "s3:PutObject", "s3:DeleteObject", "s3:AbortMultipartUpload", "s3:ListMultipartUploadParts"]
    resources = [for bucket in aws_s3_bucket.store : "${bucket.arn}/*"]
  }
  statement {
    actions   = ["s3:ListBucket", "s3:GetBucketLocation", "s3:ListBucketMultipartUploads"]
    resources = [for bucket in aws_s3_bucket.store : bucket.arn]
  }
}

data "aws_iam_policy_document" "units" {
  statement {
    actions   = ["s3:GetObject", "s3:PutObject", "s3:DeleteObject", "s3:AbortMultipartUpload", "s3:ListMultipartUploadParts"]
    resources = ["${aws_s3_bucket.store["large-binaries"].arn}/*"]
  }
  statement {
    actions   = ["s3:ListBucket", "s3:GetBucketLocation", "s3:ListBucketMultipartUploads"]
    resources = [aws_s3_bucket.store["large-binaries"].arn]
  }
  # The builds of Python environments, which units only read: builders upload through links the
  # unit manager signs with the services' keys. Units list them too, so that a build not made yet
  # is answered as not there (404, not 403).
  statement {
    actions   = ["s3:GetObject"]
    resources = ["${aws_s3_bucket.store["environments"].arn}/*"]
  }
  statement {
    actions   = ["s3:ListBucket"]
    resources = [aws_s3_bucket.store["environments"].arn]
  }
}

resource "aws_iam_user" "store" {
  for_each = toset(["services", "units"])
  name     = "${var.name}-store-${each.key}"
}

resource "aws_iam_user_policy" "services" {
  name   = "the-object-store"
  user   = aws_iam_user.store["services"].name
  policy = data.aws_iam_policy_document.services.json
}

resource "aws_iam_user_policy" "units" {
  name   = "large-binaries-and-environments"
  user   = aws_iam_user.store["units"].name
  policy = data.aws_iam_policy_document.units.json
}

resource "aws_iam_access_key" "store" {
  for_each = aws_iam_user.store
  user     = each.value.name
}
