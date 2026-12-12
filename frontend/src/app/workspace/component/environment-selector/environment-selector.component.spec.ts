/**
 * Licensed to the Apache Software Foundation (ASF) under one
 * or more contributor license agreements.  See the NOTICE file
 * distributed with this work for additional information
 * regarding copyright ownership.  The ASF licenses this file
 * to you under the Apache License, Version 2.0 (the
 * "License"); you may not use this file except in compliance
 * with the License.  You may obtain a copy of the License at
 *
 *   http://www.apache.org/licenses/LICENSE-2.0
 *
 * Unless required by applicable law or agreed to in writing,
 * software distributed under the License is distributed on an
 * "AS IS" BASIS, WITHOUT WARRANTIES OR CONDITIONS OF ANY
 * KIND, either express or implied.  See the License for the
 * specific language governing permissions and limitations
 * under the License.
 */

import { Component } from "@angular/core";
import { ComponentFixture, TestBed } from "@angular/core/testing";
import { FormGroup, ReactiveFormsModule } from "@angular/forms";
import { FormlyFieldConfig, FormlyModule } from "@ngx-formly/core";
import { FormlyJsonschema } from "@ngx-formly/core/json-schema";
import { FormlyNgZorroAntdModule } from "@ngx-formly/ng-zorro-antd";
import { Observable, of, throwError } from "rxjs";
import { TEXERA_FORMLY_CONFIG } from "../../../common/formly/formly-config";
import {
  isBasedOn,
  PythonEnvironment,
  PythonEnvironmentService,
} from "../../service/python-environment/python-environment.service";
import { EnvironmentSelectorComponent } from "./environment-selector.component";

// The property the backend generates for an operator that runs Python (RunsInEnvironment).
const SCHEMA = {
  type: "object",
  properties: {
    environment: {
      type: "integer",
      nullable: true,
      title: "Environment",
      widget: { formlyConfig: { type: "environment" } },
    },
  },
};

/**
 * Default and Plotting, as Texera comes with them; the user's nlp, based on Plotting, and stats,
 * based on Default; and the reader's deep, based on nlp, which they share with the user.
 */
const DEFAULT: PythonEnvironment = { rid: 1, name: "Default", packages: {}, own: false, builtinKey: "default" };
const PLOTTING: PythonEnvironment = {
  rid: 2,
  name: "Plotting",
  packages: {},
  own: false,
  builtinKey: "plotting",
  base: { rid: 1, builtinKey: "default" },
};
const NLP: PythonEnvironment = {
  rid: 3,
  name: "nlp",
  packages: {},
  own: true,
  base: { rid: 2, builtinKey: "plotting" },
};
const STATS: PythonEnvironment = {
  rid: 4,
  name: "stats",
  packages: {},
  own: true,
  base: { rid: 1, builtinKey: "default" },
};
const DEEP: PythonEnvironment = {
  rid: 5,
  name: "deep",
  packages: {},
  own: false,
  ownerName: "reader",
  base: { rid: 3 },
};
const ALL = [DEFAULT, PLOTTING, NLP, STATS, DEEP];

@Component({
  template:
    "<form [formGroup]='form'><formly-form [form]='form' [fields]='fields' [model]='model'></formly-form></form>",
  imports: [ReactiveFormsModule, FormlyModule],
})
class HostComponent {
  form = new FormGroup({});
  fields: FormlyFieldConfig[] = [];
  model: Record<string, unknown> = {};
}

describe("EnvironmentSelectorComponent", () => {
  let fixture: ComponentFixture<HostComponent>;
  let host: HostComponent;
  let listed: Observable<PythonEnvironment[]>;

  /** Renders the property as the operator panel does, for an operator that needs `required`. */
  async function render(model: Record<string, unknown>, required?: string): Promise<EnvironmentSelectorComponent> {
    const field = TestBed.inject(FormlyJsonschema).toFieldConfig(SCHEMA as never, {
      map: (mapped: FormlyFieldConfig) =>
        mapped.type === "environment"
          ? { ...mapped, props: { ...mapped.props, requiredEnvironment: required } }
          : mapped,
    });
    host.fields = [field];
    host.model = model;
    fixture.detectChanges();
    await fixture.whenStable();
    fixture.detectChanges();
    return fixture.debugElement.query(el => el.componentInstance instanceof EnvironmentSelectorComponent)
      .componentInstance;
  }

  const labels = (choices: { label: string }[]) => choices.map(choice => choice.label);

  beforeEach(async () => {
    listed = of(ALL);
    await TestBed.configureTestingModule({
      imports: [HostComponent, FormlyModule.forRoot(TEXERA_FORMLY_CONFIG), FormlyNgZorroAntdModule],
      providers: [{ provide: PythonEnvironmentService, useValue: { list: () => listed } }],
    }).compileComponents();
    fixture = TestBed.createComponent(HostComponent);
    host = fixture.componentInstance;
  });

  it("offers the environments based on the one the operator needs, which it runs in without a pick", async () => {
    const selector = await render({}, "plotting");

    expect(selector.noneLabel).toBe("Plotting, which it needs");
    // Default and stats are not based on Plotting; deep is, through nlp.
    expect(labels(selector.others)).toEqual(["nlp", "deep, reader's"]);
    expect(selector.builtins).toEqual([]);
    expect(selector.apart).toBeUndefined();
  });

  it("offers every environment the user may use to an operator that needs none, which runs in Default", async () => {
    const selector = await render({});

    expect(selector.noneLabel).toBe("Default");
    expect(labels(selector.others)).toEqual(["nlp", "stats", "deep, reader's"]);
    expect(labels(selector.builtins)).toEqual(["Plotting"]);
  });

  it("writes the id of the environment picked into the operator's properties", async () => {
    const selector = await render({}, "plotting");

    selector.formControl.setValue(NLP.rid);
    fixture.detectChanges();

    expect(host.form.value).toEqual({ environment: NLP.rid });
  });

  it("still shows an environment picked earlier that the operator cannot run in, and says why", async () => {
    expect((await render({ environment: STATS.rid }, "plotting")).apart).toEqual({
      value: STATS.rid,
      label: "stats, which is not based on Plotting",
    });
  });

  it("still shows an environment picked earlier that the user can no longer use", async () => {
    expect((await render({ environment: 99 })).apart).toEqual({
      value: 99,
      label: "Environment 99, which you cannot use",
    });
  });

  it("says when the environments cannot be listed, and offers only the one it runs in without a pick", async () => {
    listed = throwError(() => new Error("catalog down"));
    const selector = await render({ environment: NLP.rid }, "plotting");

    expect(selector.unlisted).toBe(true);
    expect(fixture.nativeElement.querySelector("[role=alert]")?.textContent).toContain(
      "Your environments could not be listed"
    );
    expect(selector.others).toEqual([]);
    expect(selector.apart).toEqual({ value: NLP.rid, label: `Environment ${NLP.rid}` });
  });
});

describe("isBasedOn", () => {
  it("takes every environment as based on Default", () => {
    expect(isBasedOn(STATS, "default", ALL)).toBe(true);
    expect(isBasedOn({ ...STATS, base: undefined }, "default", [])).toBe(true);
  });

  it("follows bases through the environments the user may use, and stops at one it has seen", () => {
    expect(isBasedOn(PLOTTING, "plotting", ALL)).toBe(true);
    expect(isBasedOn(DEEP, "plotting", ALL)).toBe(true);
    expect(isBasedOn(DEEP, "plotting", [DEEP])).toBe(false);
    const loop: PythonEnvironment = { rid: 9, name: "loop", packages: {}, own: true, base: { rid: 9 } };
    expect(isBasedOn(loop, "plotting", [loop])).toBe(false);
  });
});
