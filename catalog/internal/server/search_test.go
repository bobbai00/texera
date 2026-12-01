// Licensed to the Apache Software Foundation (ASF) under one
// or more contributor license agreements.  See the NOTICE file
// distributed with this work for additional information
// regarding copyright ownership.  The ASF licenses this file
// to you under the Apache License, Version 2.0 (the
// "License"); you may not use this file except in compliance
// with the License.  You may obtain a copy of the License at
//
//   http://www.apache.org/licenses/LICENSE-2.0
//
// Unless required by applicable law or agreed to in writing,
// software distributed under the License is distributed on an
// "AS IS" BASIS, WITHOUT WARRANTIES OR CONDITIONS OF ANY
// KIND, either express or implied.  See the License for the
// specific language governing permissions and limitations
// under the License.

package server_test

import (
	"net/url"
	"sort"
	"strings"
	"testing"

	"github.com/apache/texera/catalog/internal/server"
)

// A search finds a word in any of its forms, as the agent asks for one: "brain" finds a dataset
// whose description says "brains", and "image" one that says "imaging".
func TestASearchFindsAWordInAnyOfItsForms(t *testing.T) {
	h := newHarness(t)
	p := server.Prefix
	describe := func(e envelope, description string) {
		h.mustJSON("alice", "PATCH", p+"/resources/"+rid(e), map[string]any{"description": description}, nil)
	}
	spots := h.create("alice", "datasets", "Mouse-brain-spots", map[string]any{"format": "csv"})
	describe(spots, "The bright spots a scan found in one mouse brain.")
	checked := h.create("alice", "datasets", "Checked-spots", map[string]any{"format": "csv"})
	describe(checked, "Bright spots of two other mouse brains, each checked by eye.")
	scans := h.create("alice", "datasets", "Tile-scans", map[string]any{"format": "csv"})
	describe(scans, "The imaging run of a microscope, tile by tile.")
	other := h.create("alice", "datasets", "Clinic-visits", map[string]any{"format": "csv"})
	describe(other, "Glucose and blood pressure at a routine visit.")

	found := func(q string) []string {
		var page struct {
			Items []envelope `json:"items"`
		}
		h.mustJSON("alice", "GET", p+"/resources?kind=dataset&q="+url.QueryEscape(q), nil, &page)
		var names []string
		for _, item := range page.Items {
			names = append(names, item.Metadata.Name)
		}
		sort.Strings(names)
		return names
	}
	for q, want := range map[string]string{
		"brain":  "Checked-spots Mouse-brain-spots",
		"brains": "Checked-spots Mouse-brain-spots",
		"image":  "Tile-scans",
		"spot":   "Checked-spots Mouse-brain-spots",
		"visit":  "Clinic-visits",
	} {
		if got := strings.Join(found(q), " "); got != want {
			t.Errorf("q=%s found %q, want %q", q, got, want)
		}
	}
}
