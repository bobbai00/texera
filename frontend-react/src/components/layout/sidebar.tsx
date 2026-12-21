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

import { Link } from "@tanstack/react-router";
import { type LucideIcon, PanelLeftCloseIcon, PanelLeftOpenIcon } from "lucide-react";
import type { ReactNode } from "react";
import { Button } from "@/components/ui/button";
import { useStoredState } from "@/components/use-stored-state";
import type { SignedInUser } from "@/lib/sign-in";
// Texera's own mark, the peacock of its logo, from the Angular app's assets. Beside it the name is text, so it reads
// in both themes, which the logo's black lettering would not.
import texeraMark from "../../../../frontend/src/assets/logos/android-chrome-192x192.png";
import { AccountMenu } from "./account-menu";
import { PageLink, type PageTarget } from "./page-link";

/** A part of the main navigation: a few pages under one heading. */
export interface NavigationGroup {
  label: string;
  items: NavigationItem[];
  /**
   * What the group lists under its links, as items of its list, from the feature that has them: such as the user's
   * recent chats, under "New chat".
   */
  more?: ReactNode;
}

/** A page of the main navigation. */
export interface NavigationItem {
  label: string;
  icon: LucideIcon;
  page: PageTarget;
  /** Whether the page stays at hand, as its icon, while the navigation is folded. */
  rail?: boolean;
}

export interface SidebarProps {
  /** Who is signed in: nobody, on a page anyone may open, such as a kind's, which lists a guest its public ones. */
  user?: Pick<SignedInUser, "name" | "email" | "avatar">;
  navigation: NavigationGroup[];
  /**
   * The project the user works in, at the top of the navigation under the way home, from the feature that has it:
   * whole, or as its icon alone while the navigation is folded. None for someone who works in no project, such as a
   * guest.
   */
  projectPicker?: (compact: boolean) => ReactNode;
}

/**
 * The main navigation, a column the height of the window to the left of every page: the way home, the pages, and at
 * its foot the user. Folded, it is a narrow rail of icons, and this browser keeps it as the user left it, on every
 * page. On a phone it is a bar above the page instead, which then keeps the whole width of the screen.
 */
export function Sidebar({ user, navigation, projectPicker }: SidebarProps) {
  const [folded, setFolded] = useStoredState("texera.sidebar.folded", stored => stored === true);
  return folded ? (
    <Rail
      user={user}
      navigation={navigation}
      projectPicker={projectPicker}
      onUnfold={() => setFolded(false)}
    />
  ) : (
    <Column
      user={user}
      navigation={navigation}
      projectPicker={projectPicker}
      onFold={() => setFolded(true)}
    />
  );
}

/**
 * The navigation unfolded: on a phone, the way home and the user, with the project and the pages in rows under them.
 */
function Column({ user, navigation, projectPicker, onFold }: SidebarProps & { onFold: () => void }) {
  return (
    <div className="flex shrink-0 flex-wrap items-center border-b bg-sidebar md:sticky md:top-0 md:h-svh md:w-60 md:flex-col md:flex-nowrap md:items-stretch md:border-r md:border-b-0">
      <div className="flex min-w-0 flex-1 items-center gap-2 px-3 py-2 md:flex-none md:pt-3">
        <Link
          to="/"
          className="flex min-w-0 items-center gap-2 rounded-md px-1 text-[length:--spacing(3.75)] font-semibold tracking-tight">
          <img
            src={texeraMark}
            alt=""
            className="size-7 shrink-0"
          />
          Texera
        </Link>
        <span className="flex-1" />
        <Button
          variant="ghost"
          size="icon-sm"
          className="hidden md:inline-flex"
          aria-label="Collapse sidebar"
          title="Collapse sidebar"
          onClick={onFold}>
          <PanelLeftCloseIcon />
        </Button>
      </div>
      <div className="px-2 md:order-last md:border-t md:p-2">
        <AccountMenu user={user} />
      </div>
      {projectPicker && <div className="w-full px-2 pb-2 md:pt-1">{projectPicker(false)}</div>}
      {/* As tall as the window beside the page, and scrolled inside: a group that lists many things, as the chats do,
          makes no page longer than it is. */}
      <nav
        aria-label="Main"
        className="w-full overflow-x-auto px-2 pb-2 md:min-h-0 md:flex-1 md:overflow-x-hidden md:overflow-y-auto md:pt-1">
        {/* On a phone the groups run on as one row, without their headings. */}
        <div className="flex gap-1 md:block">
          {navigation.map(group => (
            <ul
              key={group.label}
              aria-label={group.label}
              className="flex gap-1 md:mb-4 md:block md:space-y-0.5">
              <li
                aria-hidden
                className="hidden px-2 pb-1 text-xs font-medium text-muted-foreground md:block">
                {group.label}
              </li>
              {group.items.map(({ label, icon: Icon, page }) => (
                <li key={label}>
                  <PageLink
                    page={page}
                    className="flex items-center gap-2.5 rounded-lg px-2 py-1 text-sm whitespace-nowrap hover:bg-accent hover:text-accent-foreground"
                    activeClassName="bg-accent font-medium text-accent-foreground">
                    <Icon
                      aria-hidden
                      className="size-4 shrink-0 text-muted-foreground"
                    />
                    {label}
                  </PageLink>
                </li>
              ))}
              {group.more}
            </ul>
          ))}
        </div>
      </nav>
    </div>
  );
}

/**
 * The navigation folded: the way home, the way to unfold it, the project, the pages that stay at hand, and the user.
 */
function Rail({ user, navigation, projectPicker, onUnfold }: SidebarProps & { onUnfold: () => void }) {
  const kept = navigation.flatMap(group => group.items.filter(item => item.rail));
  return (
    <div className="flex shrink-0 items-center gap-1 border-b bg-sidebar px-2 py-2 md:sticky md:top-0 md:h-svh md:w-12 md:flex-col md:border-r md:border-b-0 md:px-0 md:py-3">
      <Link
        to="/"
        aria-label="Texera"
        title="Texera"
        className="rounded-md md:mb-1">
        <img
          src={texeraMark}
          alt=""
          className="size-7"
        />
      </Link>
      <Button
        variant="ghost"
        size="icon-sm"
        aria-label="Expand sidebar"
        title="Expand sidebar"
        onClick={onUnfold}>
        <PanelLeftOpenIcon />
      </Button>
      {projectPicker?.(true)}
      <nav
        aria-label="Main"
        className="flex items-center gap-1 md:flex-col">
        {kept.map(({ label, icon: Icon, page }) => (
          <Button
            key={label}
            asChild
            variant="ghost"
            size="icon-sm">
            <PageLink
              page={page}
              aria-label={label}
              title={label}
              activeClassName="bg-accent text-accent-foreground">
              <Icon />
            </PageLink>
          </Button>
        ))}
      </nav>
      <span className="flex-1" />
      <AccountMenu
        user={user}
        compact
      />
    </div>
  );
}
