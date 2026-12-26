'use client';

import { Button } from '@/components/ui/button';
import {
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuItem,
  DropdownMenuSeparator,
  DropdownMenuTrigger,
} from '@/components/ui/dropdown-menu';
import { User, Settings, ShieldCheck, ScrollText, LogOut, Bot, Tag, Scale } from 'lucide-react';
import Link from 'next/link';
import { Avatar } from '@/components/avatar';
import { useSignOut } from '@/hooks/use-sign-out';

interface UserProfile {
  userId: string;
  displayName: string;
  email: string;
  isAdmin: boolean;
  emailVerified: boolean;
  avatarKey: string | null;
  appTheme: string;
}

interface UserMenuProperties {
  profile: UserProfile;
}

/** GitHub mark (lucide dropped brand icons); sized to match the lucide menu icons. */
function GithubIcon() {
  return (
    <svg viewBox="0 0 16 16" fill="currentColor" aria-hidden="true" className="h-4 w-4 shrink-0">
      <path d="M8 0C3.58 0 0 3.58 0 8c0 3.54 2.29 6.53 5.47 7.59.4.07.55-.17.55-.38 0-.19-.01-.82-.01-1.49-2.01.37-2.53-.49-2.69-.94-.09-.23-.48-.94-.82-1.13-.28-.15-.68-.52-.01-.53.63-.01 1.08.58 1.23.82.72 1.21 1.87.87 2.33.66.07-.52.28-.87.51-1.07-1.78-.2-3.64-.89-3.64-3.95 0-.87.31-1.59.82-2.15-.08-.2-.36-1.02.08-2.12 0 0 .67-.21 2.2.82.64-.18 1.32-.27 2-.27.68 0 1.36.09 2 .27 1.53-1.04 2.2-.82 2.2-.82.44 1.1.16 1.92.08 2.12.51.56.82 1.27.82 2.15 0 3.07-1.87 3.75-3.65 3.95.29.25.54.73.54 1.48 0 1.07-.01 1.93-.01 2.2 0 .21.15.46.55.38A8.013 8.013 0 0016 8c0-4.42-3.58-8-8-8z" />
    </svg>
  );
}

/** Dropdown menu in the sidebar header exposing account, theme, and sign-out actions. */
export function UserMenu({ profile }: UserMenuProperties) {
  const { requestSignOut, question } = useSignOut();

  return (
    <>
      <DropdownMenu>
        <DropdownMenuTrigger asChild>
          <Button
            variant="ghost"
            icon={<Avatar avatarKey={profile.avatarKey} displayName={profile.displayName} size={28} motion="hover" />}
            opens="menu"
            tooltip="Your account"
          >
            <span className="sr-only sm:not-sr-only">{profile.displayName}</span>
          </Button>
        </DropdownMenuTrigger>
        <DropdownMenuContent className="min-w-[200px]" align="end">
          <DropdownMenuItem asChild>
            <Link href="/dashboard/account" className="cursor-pointer gap-2">
              <User className="h-4 w-4 shrink-0" />
              Account
            </Link>
          </DropdownMenuItem>
          <DropdownMenuItem asChild>
            <Link href="/dashboard/settings" className="cursor-pointer gap-2">
              <Settings className="h-4 w-4 shrink-0" />
              Settings
            </Link>
          </DropdownMenuItem>

          {profile.isAdmin && (
            <>
              <DropdownMenuSeparator />
              <DropdownMenuItem asChild>
                <Link href="/dashboard/admin" className="cursor-pointer gap-2">
                  <ShieldCheck className="h-4 w-4 shrink-0" />
                  Administrator Settings
                </Link>
              </DropdownMenuItem>
              <DropdownMenuItem asChild>
                <Link href="/dashboard/admin/agents" className="cursor-pointer gap-2">
                  <Bot className="h-4 w-4 shrink-0" />
                  AI Agents
                </Link>
              </DropdownMenuItem>
              <DropdownMenuItem asChild>
                <Link href="/dashboard/admin/audit-log" className="cursor-pointer gap-2">
                  <ScrollText className="h-4 w-4 shrink-0" />
                  Audit Log
                </Link>
              </DropdownMenuItem>
            </>
          )}

          <DropdownMenuSeparator />
          <DropdownMenuItem asChild>
            <a
              href="https://github.com/asciidocollab/asciidocollab"
              target="_blank"
              rel="noopener noreferrer"
              className="cursor-pointer gap-2"
            >
              <GithubIcon />
              GitHub
            </a>
          </DropdownMenuItem>
          <DropdownMenuItem asChild>
            <a
              href="https://github.com/asciidocollab/asciidocollab/releases"
              target="_blank"
              rel="noopener noreferrer"
              className="cursor-pointer gap-2"
            >
              <Tag className="h-4 w-4 shrink-0" />
              Version {process.env.NEXT_PUBLIC_APP_VERSION}
            </a>
          </DropdownMenuItem>
          <DropdownMenuItem asChild>
            <a href="/THIRD-PARTY-NOTICES.txt" target="_blank" className="cursor-pointer gap-2">
              <Scale className="h-4 w-4 shrink-0" />
              Licenses
            </a>
          </DropdownMenuItem>
          <DropdownMenuItem
            className="cursor-pointer gap-2"
            onSelect={requestSignOut}
          >
            <LogOut className="h-4 w-4 shrink-0" />
            Log Out
          </DropdownMenuItem>
        </DropdownMenuContent>
      </DropdownMenu>
      {question}
    </>
  );
}
