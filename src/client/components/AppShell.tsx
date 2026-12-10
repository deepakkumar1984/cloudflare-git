import { useQueryClient } from "@tanstack/react-query";
import {
  Bell,
  ChevronsUpDown,
  LayoutDashboard,
  LogOut,
  Menu,
  Plus,
  Search,
  Settings,
  UserRound,
  Users,
  X,
} from "lucide-react";
import { useCallback, useEffect, useState } from "react";
import { NavLink, Outlet, useLocation, useNavigate } from "react-router-dom";
import { authClient } from "@/lib/auth";
import { useAppName } from "@/lib/meta";
import { useMe, useTodoCount } from "@/lib/queries";
import type { GroupSummary } from "@/lib/types";
import { cn } from "@/lib/utils";
import { CommandPalette } from "./CommandPalette";
import { NewGroupDialog } from "./QuickCreateDialogs";
import { ThemeToggle } from "./ThemeToggle";
import { Avatar } from "./ui/avatar";
import {
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuItem,
  DropdownMenuLabel,
  DropdownMenuSeparator,
  DropdownMenuTrigger,
} from "./ui/dropdown-menu";
import { Kbd } from "./ui/kbd";

function navClass({ isActive }: { isActive: boolean }) {
  return cn(
    "group relative flex min-h-11 items-center gap-2.5 rounded-lg px-3 text-sm font-medium text-muted transition-colors hover:bg-elevated hover:text-ink",
    isActive &&
      "bg-elevated text-ink before:absolute before:inset-y-2 before:left-0 before:w-0.5 before:rounded-full before:bg-accent"
  );
}

function TodoBell() {
  const { data } = useTodoCount();
  const count = data?.count ?? 0;
  return (
    <NavLink
      to="/todos"
      aria-label={count > 0 ? `To do, ${count} pending` : "To do"}
      title="To do"
      className="relative flex size-11 items-center justify-center rounded-lg text-muted transition-colors hover:bg-elevated hover:text-ink"
    >
      <Bell className="size-4" strokeWidth={1.5} />
      {count > 0 ? (
        <span className="absolute right-2.5 top-2.5 size-2 rounded-full bg-accent" />
      ) : null}
    </NavLink>
  );
}

function GroupLink({
  group,
  onNavigate,
}: {
  group: GroupSummary;
  onNavigate?: () => void;
}) {
  return (
    <NavLink
      to={`/groups/${group.slug}`}
      onClick={onNavigate}
      className={({ isActive }) =>
        cn(
          "group relative flex min-h-11 items-center gap-2.5 rounded-lg px-3 text-sm text-muted transition-colors hover:bg-elevated hover:text-ink",
          isActive &&
            "bg-elevated font-medium text-ink before:absolute before:inset-y-2 before:left-0 before:w-0.5 before:rounded-full before:bg-accent"
        )
      }
      title={group.name}
    >
      {group.personal ? (
        <UserRound className="size-4 shrink-0 text-faint" strokeWidth={1.5} />
      ) : (
        <Users className="size-4 shrink-0 text-faint" strokeWidth={1.5} />
      )}
      <span className="truncate">{group.name}</span>
    </NavLink>
  );
}

function SidebarContent({
  onNavigate,
  onOpenPalette,
  onNewGroup,
}: {
  onNavigate?: () => void;
  onOpenPalette?: () => void;
  onNewGroup?: () => void;
}) {
  const appName = useAppName();
  const { data, isLoading } = useMe();
  const todoCount = useTodoCount().data?.count ?? 0;
  const navigate = useNavigate();
  const queryClient = useQueryClient();

  const groups = data?.groups ?? [];
  const user = data?.user;

  async function signOut() {
    await authClient.signOut();
    queryClient.clear();
    navigate("/sign-in", { replace: true });
  }

  return (
    <div className="flex h-full flex-col bg-surface">
      <div className="flex h-16 items-center gap-2.5 px-4">
        <NavLink
          to="/"
          className="flex min-h-11 items-center gap-2.5"
          onClick={onNavigate}
        >
          <img src="/mark.svg" alt="" className="size-7 rounded-lg" />
          <span className="text-base font-semibold tracking-[-0.01em] text-ink">
            {appName}
          </span>
        </NavLink>
      </div>

      <div className="px-3 pb-4">
        <button
          type="button"
          onClick={() => {
            onNavigate?.();
            onOpenPalette?.();
          }}
          className="flex h-11 w-full items-center gap-2.5 rounded-lg border border-line bg-canvas px-3 text-sm text-muted transition-colors hover:border-line-strong hover:text-ink"
        >
          <Search className="size-4 shrink-0 text-faint" strokeWidth={1.5} />
          <span className="flex-1 text-left">Search</span>
          <Kbd>⌘K</Kbd>
        </button>
      </div>

      <nav className="space-y-1 px-3" aria-label="Primary">
        <NavLink to="/" end className={navClass} onClick={onNavigate}>
          <LayoutDashboard className="size-4 shrink-0" strokeWidth={1.5} />
          Dashboard
        </NavLink>
        <NavLink to="/groups" end className={navClass} onClick={onNavigate}>
          <Users className="size-4 shrink-0" strokeWidth={1.5} />
          Groups
        </NavLink>
        <NavLink to="/todos" className={navClass} onClick={onNavigate}>
          <Bell className="size-4 shrink-0" strokeWidth={1.5} />
          <span className="flex-1">To do</span>
          {todoCount > 0 ? (
            <span className="rounded-md bg-accent-soft px-2 py-0.5 font-mono text-xs font-medium tabular-nums text-accent-strong">
              {todoCount > 99 ? "99+" : todoCount}
            </span>
          ) : null}
        </NavLink>
      </nav>

      <div className="mt-6 flex items-center justify-between pl-6 pr-3 pb-1">
        <span className="mono-label">Groups</span>
        <button
          type="button"
          onClick={() => {
            onNavigate?.();
            onNewGroup?.();
          }}
          className="flex size-11 items-center justify-center rounded-lg text-muted transition-colors hover:bg-elevated hover:text-ink"
          title="New group"
          aria-label="New group"
        >
          <Plus className="size-4" strokeWidth={1.5} />
        </button>
      </div>

      <div className="flex-1 space-y-1 overflow-y-auto px-3 pb-4">
        {isLoading
          ? [1, 2, 3].map((key) => (
              <div key={key} className="mx-3 my-2 h-7 rounded-md bg-elevated" />
            ))
          : groups.map((group) => (
              <GroupLink key={group.id} group={group} onNavigate={onNavigate} />
            ))}
        {!isLoading && groups.length === 0 ? (
          <p className="px-3 py-2 text-xs leading-5 text-faint">
            Create a group to organize projects
          </p>
        ) : null}
      </div>

      <div className="border-t border-line p-3">
        <div className="mb-1.5 flex items-center justify-between gap-1">
          <NavLink
            to="/settings"
            onClick={onNavigate}
            className={({ isActive }) =>
              cn(
                "flex min-h-11 flex-1 items-center gap-2.5 rounded-lg px-3 text-sm font-medium text-muted transition-colors hover:bg-elevated hover:text-ink",
                isActive && "bg-elevated text-ink"
              )
            }
          >
            <Settings className="size-4 shrink-0" strokeWidth={1.5} />
            Settings
          </NavLink>
          <ThemeToggle />
        </div>

        {user ? (
          <DropdownMenu>
            <DropdownMenuTrigger asChild>
              <button
                type="button"
                className="flex min-h-12 w-full items-center gap-2.5 rounded-lg border border-transparent px-2.5 py-2 text-left transition-colors hover:border-line hover:bg-elevated"
              >
                <Avatar name={user.name} src={user.image} className="size-8" />
                <div className="min-w-0 flex-1">
                  <p className="truncate text-sm font-medium text-ink">
                    {user.name}
                  </p>
                  <p className="truncate font-mono text-xs text-faint">
                    @{user.displayUsername || user.username || "user"}
                  </p>
                </div>
                <ChevronsUpDown
                  className="size-4 shrink-0 text-faint"
                  strokeWidth={1.5}
                />
              </button>
            </DropdownMenuTrigger>
            <DropdownMenuContent align="end" side="top" className="w-60">
              <DropdownMenuLabel className="truncate">
                {user.email}
              </DropdownMenuLabel>
              <DropdownMenuSeparator />
              <DropdownMenuItem asChild>
                <NavLink to="/settings" onClick={onNavigate}>
                  <Settings className="size-4" strokeWidth={1.5} />
                  Account settings
                </NavLink>
              </DropdownMenuItem>
              <DropdownMenuItem onSelect={signOut}>
                <LogOut className="size-4" strokeWidth={1.5} />
                Sign out
              </DropdownMenuItem>
            </DropdownMenuContent>
          </DropdownMenu>
        ) : (
          <div className="h-12 rounded-lg bg-elevated" />
        )}
      </div>
    </div>
  );
}

function isProjectRoute(pathname: string) {
  const parts = pathname.split("/").filter(Boolean);
  if (parts[0] !== "groups" || parts.length < 3) return false;
  const section = parts[2];
  return (
    section !== "members" && section !== "settings" && section !== "projects"
  );
}

export function AppShell() {
  const appName = useAppName();
  const [mobileOpen, setMobileOpen] = useState(false);
  const [paletteOpen, setPaletteOpen] = useState(false);
  const [newGroupOpen, setNewGroupOpen] = useState(false);
  const closeMobile = useCallback(() => setMobileOpen(false), []);
  const openPalette = useCallback(() => setPaletteOpen(true), []);
  const openNewGroup = useCallback(() => setNewGroupOpen(true), []);
  const location = useLocation();
  const projectRoute = isProjectRoute(location.pathname);

  useEffect(() => {
    function onKey(event: KeyboardEvent) {
      const target = event.target as HTMLElement | null;
      const editable =
        !!target &&
        (target.tagName === "INPUT" ||
          target.tagName === "TEXTAREA" ||
          target.tagName === "SELECT" ||
          target.isContentEditable);
      if ((event.metaKey || event.ctrlKey) && event.key.toLowerCase() === "k") {
        event.preventDefault();
        setPaletteOpen((value) => !value);
        return;
      }
      if (
        event.key === "/" &&
        !editable &&
        !event.metaKey &&
        !event.ctrlKey &&
        !event.altKey
      ) {
        event.preventDefault();
        setPaletteOpen(true);
      }
    }
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, []);

  return (
    <div className="flex h-dvh min-h-0 overflow-hidden bg-canvas">
      <aside className="hidden h-full w-64 shrink-0 border-r border-line lg:block">
        <SidebarContent onOpenPalette={openPalette} onNewGroup={openNewGroup} />
      </aside>

      <CommandPalette open={paletteOpen} onOpenChange={setPaletteOpen} />
      <NewGroupDialog open={newGroupOpen} onOpenChange={setNewGroupOpen} />

      <div className="flex min-h-0 min-w-0 flex-1 flex-col">
        <header className="flex h-16 shrink-0 items-center justify-between border-b border-line bg-surface px-3 lg:hidden">
          <button
            type="button"
            className="flex size-11 items-center justify-center rounded-lg text-muted transition-colors hover:bg-elevated hover:text-ink"
            onClick={() => setMobileOpen(true)}
            aria-label="Open navigation"
          >
            <Menu className="size-5" strokeWidth={1.5} />
          </button>
          <NavLink to="/" className="flex min-h-11 items-center gap-2">
            <img src="/mark.svg" alt="" className="size-7 rounded-lg" />
            <span className="text-base font-semibold text-ink">{appName}</span>
          </NavLink>
          <div className="flex items-center gap-1">
            <TodoBell />
            <button
              type="button"
              onClick={openPalette}
              className="flex size-11 items-center justify-center rounded-lg text-muted transition-colors hover:bg-elevated hover:text-ink"
              aria-label="Search"
            >
              <Search className="size-4" strokeWidth={1.5} />
            </button>
            <ThemeToggle />
          </div>
        </header>

        {mobileOpen ? (
          <div className="fixed inset-0 z-50 lg:hidden">
            <button
              type="button"
              className="animate-overlay-in absolute inset-0 bg-black/50"
              onClick={closeMobile}
              aria-label="Close navigation"
            />
            <div className="absolute inset-y-0 left-0 w-72 border-r border-line bg-surface shadow-float">
              <button
                type="button"
                className="absolute right-2 top-2.5 z-10 flex size-11 items-center justify-center rounded-lg text-muted hover:bg-elevated hover:text-ink"
                onClick={closeMobile}
                aria-label="Close navigation"
              >
                <X className="size-4" strokeWidth={1.5} />
              </button>
              <SidebarContent
                onNavigate={closeMobile}
                onOpenPalette={openPalette}
                onNewGroup={openNewGroup}
              />
            </div>
          </div>
        ) : null}

        <main className="min-h-0 w-full flex-1 overflow-y-auto [scrollbar-gutter:stable]">
          <div
            className={cn(
              "flex min-h-full w-full flex-col",
              !projectRoute && "page-container py-6 sm:py-8"
            )}
          >
            <Outlet />
          </div>
        </main>
      </div>
    </div>
  );
}
