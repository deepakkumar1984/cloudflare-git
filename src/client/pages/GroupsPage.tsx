import { FolderGit2, Lock, Plus, Search, Users, X } from "lucide-react";
import { useMemo, useState } from "react";
import { Link } from "react-router-dom";
import { EmptyState } from "@/components/EmptyState";
import { ErrorState } from "@/components/FeedbackState";
import { PageHeader } from "@/components/PageHeader";
import { NewGroupDialog } from "@/components/QuickCreateDialogs";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { useMe } from "@/lib/queries";
import { formatRole, formatVisibility, roleTone } from "@/lib/utils";

export function GroupsPage() {
  const { data, isLoading, error, refetch } = useMe();
  const [query, setQuery] = useState("");
  const [newGroupOpen, setNewGroupOpen] = useState(false);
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
    <div className="space-y-6">
      <PageHeader
        title="Groups"
        meta={`${filtered.length}${query.trim() ? ` of ${groups.length}` : ""}`}
        description="Organize repositories and manage team permissions"
        actions={
          <Button variant="primary" onClick={() => setNewGroupOpen(true)}>
            <Plus className="size-4" strokeWidth={1.5} />
            New group
          </Button>
        }
      />

      {groups.length > 0 ? (
        <div className="relative max-w-md">
          <Search
            className="pointer-events-none absolute left-3.5 top-1/2 size-4 -translate-y-1/2 text-faint"
            strokeWidth={1.5}
          />
          <Input
            value={query}
            onChange={(event) => setQuery(event.target.value)}
            placeholder="Filter groups by name or path"
            className="pl-10 pr-11"
            aria-label="Filter groups"
          />
          {query ? (
            <button
              type="button"
              onClick={() => setQuery("")}
              aria-label="Clear filter"
              className="absolute right-0.5 top-1/2 flex size-10 -translate-y-1/2 items-center justify-center rounded-md text-faint hover:text-ink"
            >
              <X className="size-4" strokeWidth={1.5} />
            </button>
          ) : null}
        </div>
      ) : null}

      <div className="min-h-[280px]">
        {isLoading ? (
          <div className="grid gap-4 md:grid-cols-2 xl:grid-cols-3">
            {[1, 2, 3].map((key) => (
              <div key={key} className="h-44 rounded-xl bg-elevated" />
            ))}
          </div>
        ) : error ? (
          <ErrorState
            title="Could not load groups"
            onRetry={() => void refetch()}
          />
        ) : filtered.length === 0 ? (
          <EmptyState
            icon={Users}
            className="min-h-[240px]"
            title={query ? "No matching groups" : "No groups yet"}
            description={
              query
                ? "Try a different search term or clear your filter."
                : "Create a group for a team, client, or product area."
            }
            action={
              query ? (
                <Button
                  type="button"
                  variant="secondary"
                  onClick={() => setQuery("")}
                >
                  Clear filter
                </Button>
              ) : (
                <Button variant="primary" onClick={() => setNewGroupOpen(true)}>
                  <Plus className="size-4" strokeWidth={1.5} />
                  Create group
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
                  <div className="flex min-w-0 items-center gap-2.5">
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
                    <h2 className="truncate text-[15px] font-medium text-ink group-hover:text-accent">
                      {group.name}
                    </h2>
                  </div>
                  <div className="flex shrink-0 items-center gap-1.5">
                    {group.personal ? (
                      <Badge tone="outline">Personal</Badge>
                    ) : null}
                    <Badge tone={roleTone(group.role)}>
                      {formatRole(group.role)}
                    </Badge>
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
                    {formatVisibility(group.visibility)}
                  </span>
                  <span className="font-medium text-muted opacity-0 transition-opacity group-hover:opacity-100">
                    Open →
                  </span>
                </div>
              </Link>
            ))}
          </div>
        )}
      </div>

      <NewGroupDialog open={newGroupOpen} onOpenChange={setNewGroupOpen} />
    </div>
  );
}
