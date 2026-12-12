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

import { NgFor, NgIf } from "@angular/common";
import { Component, OnInit } from "@angular/core";
import { ReactiveFormsModule } from "@angular/forms";
import { UntilDestroy, untilDestroyed } from "@ngneat/until-destroy";
import { FieldType, FieldTypeConfig, FormlyModule } from "@ngx-formly/core";
import { NzSelectModule } from "ng-zorro-antd/select";
import {
  builtinName,
  isBasedOn,
  PythonEnvironment,
  PythonEnvironmentService,
} from "../../service/python-environment/python-environment.service";

export interface EnvironmentSelectorProps {
  /** The key of the environment that comes with Texera the operator needs, such as "plotting", if it needs one. */
  requiredEnvironment?: string;
}

/** An environment that can be picked, by its id, and what it is shown as. */
interface Choice {
  value: number;
  label: string;
}

/**
 * Picks the environment an operator runs its Python in, among those the user may use: their own,
 * those shared with them and those that come with Texera, each based on the one the operator needs,
 * where it needs one. Picking none, or clearing a pick, runs it in the newest version of the one it
 * needs, or of Default, which therefore is not offered again. One picked earlier that is no longer
 * among them stays, so that it is seen and changed: compiling the workflow says why it cannot run in
 * it.
 */
@UntilDestroy()
@Component({
  selector: "texera-environment-selector",
  template: `
    <nz-select
      class="environment-selector"
      [formControl]="formControl"
      [formlyAttributes]="field"
      [nzPlaceHolder]="noneLabel"
      nzAllowClear
      nzShowSearch>
      <nz-option
        *ngIf="apart"
        [nzValue]="apart.value"
        [nzLabel]="apart.label"></nz-option>
      <nz-option-group
        *ngIf="others.length"
        nzLabel="Yours and shared with you">
        <nz-option
          *ngFor="let choice of others"
          [nzValue]="choice.value"
          [nzLabel]="choice.label"></nz-option>
      </nz-option-group>
      <nz-option-group
        *ngIf="builtins.length"
        nzLabel="Come with Texera">
        <nz-option
          *ngFor="let choice of builtins"
          [nzValue]="choice.value"
          [nzLabel]="choice.label"></nz-option>
      </nz-option-group>
    </nz-select>
    <div
      *ngIf="unlisted"
      class="environment-unlisted"
      role="alert">
      Your environments could not be listed, so only the one it runs in without a pick is offered.
    </div>
  `,
  imports: [NgIf, NgFor, ReactiveFormsModule, FormlyModule, NzSelectModule],
})
export class EnvironmentSelectorComponent
  extends FieldType<FieldTypeConfig<EnvironmentSelectorProps>>
  implements OnInit {
  /** The user's own environments and those shared with them, that the operator can run in. */
  others: Choice[] = [];
  /** The environments that come with Texera that the operator can run in. */
  builtins: Choice[] = [];
  /** The environment picked, where it is not among those offered. */
  apart?: Choice;
  /** Whether the environments could not be listed. */
  unlisted = false;
  /** The environments the user may use, once they are listed. */
  private listed?: PythonEnvironment[];

  constructor(private environments: PythonEnvironmentService) {
    super();
  }

  /** What no pick runs the operator in. */
  get noneLabel(): string {
    const required = this.props.requiredEnvironment;
    return required ? `${builtinName(required)}, which it needs` : builtinName("default");
  }

  ngOnInit(): void {
    this.offer();
    this.environments
      .list()
      .pipe(untilDestroyed(this))
      .subscribe({
        next: all => {
          this.listed = all;
          this.offer();
        },
        error: () => {
          this.unlisted = true;
          this.offer();
        },
      });
    this.formControl.valueChanges.pipe(untilDestroyed(this)).subscribe(() => this.offer());
  }

  private offer(): void {
    const all = this.listed ?? [];
    const required = this.props.requiredEnvironment;
    const fallback = required ?? "default";
    const offered = all.filter(
      environment => environment.builtinKey !== fallback && (!required || isBasedOn(environment, required, all))
    );
    this.others = offered
      .filter(environment => environment.builtinKey === undefined)
      .map(environment => ({
        value: environment.rid,
        label:
          environment.own || environment.ownerName === undefined
            ? environment.name
            : `${environment.name}, ${environment.ownerName}'s`,
      }));
    this.builtins = offered
      .filter(environment => environment.builtinKey !== undefined)
      .map(environment => ({ value: environment.rid, label: environment.name }));
    const value: unknown = this.formControl.value;
    this.apart =
      typeof value === "number" && !offered.some(environment => environment.rid === value)
        ? { value, label: pickedLabel(value, all, required, this.listed !== undefined) }
        : undefined;
  }
}

/**
 * What the environment picked is shown as where it is not offered: why, once the environments are
 * listed. The one that none stands for is offered as none, but may have been picked itself.
 */
function pickedLabel(
  rid: number,
  all: readonly PythonEnvironment[],
  required: string | undefined,
  listed: boolean
): string {
  if (!listed) return `Environment ${rid}`;
  const picked = all.find(environment => environment.rid === rid);
  if (!picked) return `Environment ${rid}, which you cannot use`;
  if (required && !isBasedOn(picked, required, all)) {
    return `${picked.name}, which is not based on ${builtinName(required)}`;
  }
  return picked.name;
}
