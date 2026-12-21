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

import { cn } from "cn";
import { LogInIcon, LogOutIcon, MoonIcon, SunIcon } from "lucide-react";
import { useSyncExternalStore } from "react";
import { Button } from "@/components/ui/button";
import {
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuItem,
  DropdownMenuLabel,
  DropdownMenuSeparator,
  DropdownMenuTrigger,
} from "@/components/ui/dropdown-menu";
import { UserAvatar } from "@/components/user-avatar";
import { type SignedInUser, signOut } from "@/lib/sign-in";
import { currentTheme, setTheme, subscribeToTheme } from "@/lib/theme";
import { SignInLink } from "./sign-in-link";

export interface AccountMenuProps {
  /** Who is signed in: nobody, on a page anyone may open, such as a kind's, which lists a guest its public ones. */
  user?: Pick<SignedInUser, "name" | "email" | "avatar">;
  /** Whether it is the user's picture alone, as in the folded sidebar, rather than their picture, name and email. */
  compact?: boolean;
}

/**
 * The foot of the navigation: the signed-in user, whose menu has the theme and the way to sign out, or for someone
 * who is not signed in, the way to sign in and the theme.
 */
export function AccountMenu({ user, compact = false }: AccountMenuProps) {
  const theme = useSyncExternalStore(subscribeToTheme, currentTheme);
  const otherTheme = theme === "dark" ? "light" : "dark";
  const themeLabel = otherTheme === "dark" ? "Dark theme" : "Light theme";
  const ThemeIcon = otherTheme === "dark" ? MoonIcon : SunIcon;

  if (!user) {
    return (
      <div className={cn("flex items-center gap-1", compact && "md:flex-col")}>
        {compact ? (
          <Button
            asChild
            variant="ghost"
            size="icon-sm">
            <SignInLink
              aria-label="Sign in"
              title="Sign in">
              <LogInIcon />
            </SignInLink>
          </Button>
        ) : (
          <Button
            asChild
            variant="outline"
            className="md:flex-1">
            <SignInLink>Sign in</SignInLink>
          </Button>
        )}
        <Button
          variant="ghost"
          size="icon-sm"
          aria-label={themeLabel}
          title={themeLabel}
          onClick={() => setTheme(otherTheme)}>
          <ThemeIcon />
        </Button>
      </div>
    );
  }

  return (
    <DropdownMenu>
      <DropdownMenuTrigger asChild>
        <Button
          variant="ghost"
          aria-label="Account"
          // On a phone, where the navigation is a bar on top, the user is their picture alone too.
          className={cn("size-9 p-0", !compact && "md:h-11 md:w-full md:justify-start md:gap-2.5 md:px-2")}>
          <UserAvatar
            name={user.name}
            picture={user.avatar}
          />
          {!compact && (
            <span className="hidden min-w-0 flex-1 text-left md:block">
              <span className="block truncate text-sm font-medium">{user.name}</span>
              {user.email && (
                <span className="block truncate text-xs font-normal text-muted-foreground">{user.email}</span>
              )}
            </span>
          )}
        </Button>
      </DropdownMenuTrigger>
      {/* As wide as the button it opens from at the foot of the unfolded navigation. */}
      <DropdownMenuContent
        side="top"
        align="start"
        className="w-56">
        {user.email && (
          <>
            <DropdownMenuLabel>{user.email}</DropdownMenuLabel>
            <DropdownMenuSeparator />
          </>
        )}
        <DropdownMenuItem onSelect={() => setTheme(otherTheme)}>
          <ThemeIcon />
          {themeLabel}
        </DropdownMenuItem>
        <DropdownMenuSeparator />
        <DropdownMenuItem onSelect={signOut}>
          <LogOutIcon />
          Sign out
        </DropdownMenuItem>
      </DropdownMenuContent>
    </DropdownMenu>
  );
}
