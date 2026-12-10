import { FolderGit2, Lock, Plus, Search, Users, X } from "lucide-react";
import { useMemo, useState } from "react";
import { Link } from "react-router-dom";
import { EmptyState } from "@/components/EmptyState";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { useMe } from "@/lib/queries";
import { roleTone } from "@/lib/utils";

export function GroupsPage() {
  const { data, isLoading } = useMe();
  const [query, setQuery] = useState("");
  const groups = data?.groups ?? [];

  const filtered = useMemo(() => {
    const value = query.trim().toLowerCase();
    if (!value) return groups;
    return groups.filter(
      (group) =>
        group.name.toLowerCase().includes(value) ||
        group.slug.toLowerCase().includes(value)
    );
  }, [groups, query]);

  return (
    <div className="space-y-5">
      <header className="flex flex-wrap items-center justify-between gap-3">
        <div className="flex items-baseline gap-2.5">
          <h1 className="text-xl font-medium tracking-[-0.015em] text-ink">
            Groups
          </h1>
          <span className="font-mono text-xs tabular-nums text-faint">
            {filtered.length}
            {query.trim() ? ` of ${groups.length}` : ""}
          </span>
        </div>
        <Button asChild variant="primary" size="sm">
          <Link to="/groups/new">
            <Plus className="size-4" strokeWidth={1.5} />
            New group
          </Link>
        </Button>
      </header>

      <div className="relative max-w-sm">
        <Search
          className="pointer-events-none absolute left-3 top-1/2 size-4 -translate-y-1/2 text-faint"
          strokeWidth={1.5}
        />
        <Input
          value={query}
          onChange={(event) => setQuery(event.target.value)}
          placeholder="Filter groups"
          className="pl-9 pr-8"
          aria-label="Filter groups"
        />
        {query ? (
          <button
            type="button"
            onClick={() => setQuery("")}
            aria-label="Clear filter"
            className="absolute right-2.5 top-1/2 -translate-y-1/2 rounded p-0.5 text-faint hover:text-ink"
          >
            <X className="size-3.5" strokeWidth={1.5} />
          </button>
        ) : null}
      </div>

      <div className="min-h-[280px]">
        {isLoading ? (
          <div className="grid gap-4 md:grid-cols-2 xl:grid-cols-3">
            {[1, 2, 3].map((key) => (
              <div key={key} className="h-40 rounded-xl bg-elevated" />
            ))}
          </div>
        ) : filtered.length === 0 ? (
          <EmptyState
            icon={Users}
            className="min-h-[240px]"
            title={query ? "No matching groups" : "No groups yet"}
            description={
              query
                ? "Try a shorter name or slug"
                : "Create a group for a team, a client, or an area of work. Your personal group is ready for solo projects."
            }
            action={
              query ? (
                <Button
                  type="button"
                  variant="secondary"
                  size="sm"
                  onClick={() => setQuery("")}
                >
                  Clear filter
                </Button>
              ) : (
                <Button asChild variant="primary" size="sm">
                  <Link to="/groups/new">
                    <Plus className="size-4" strokeWidth={1.5} />
                    Create a group
                  </Link>
                </Button>
              )
            }
          />
        ) : (
          <div className="grid gap-4 md:grid-cols-2 xl:grid-cols-3">
            {filtered.map((group) => (
              <Link
                key={group.id}
                to={`/groups/${group.slug}`}
                className="group flex flex-col rounded-xl border border-line bg-surface p-5 shadow-card transition-colors hover:border-line-strong"
              >
                <div className="flex items-start justify-between gap-3">
                  <div className="flex min-w-0 items-center gap-2">
                    {group.personal ? (
                      <Users
                        className="size-4 shrink-0 text-faint"
                        strokeWidth={1.5}
                      />
                    ) : (
                      <FolderGit2
                        className="size-4 shrink-0 text-faint"
                        strokeWidth={1.5}
                      />
                    )}
                    <h2 className="truncate text-sm font-medium text-ink">
                      {group.name}
                    </h2>
                  </div>
                  <div className="flex shrink-0 items-center gap-1.5">
                    {group.personal ? (
                      <Badge tone="outline">Personal</Badge>
                    ) : null}
                    {group.role ? (
                      <Badge tone={roleTone(group.role)}>{group.role}</Badge>
                    ) : (
                      <Badge tone="outline">Read only</Badge>
                    )}
                  </div>
                </div>
                <p className="mt-1 font-mono text-xs text-faint">
                  {group.slug}
                </p>
                <p className="mt-3 line-clamp-2 min-h-10 text-[13px] leading-5 text-muted">
                  {group.description || "No description"}
                </p>
                <div className="mt-4 flex items-center justify-between border-t border-line pt-3 text-xs text-faint">
                  <span className="flex items-center gap-1.5">
                    <Lock className="size-3.5" strokeWidth={1.5} />
                    {group.visibility}
                  </span>
                  <span className="text-muted opacity-0 transition-opacity group-hover:opacity-100">
                    Open →
                  </span>
                </div>
              </Link>
            ))}
          </div>
        )}
      </div>
    </div>
  );
}
