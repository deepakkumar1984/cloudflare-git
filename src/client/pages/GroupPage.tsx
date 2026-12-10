import {
  Archive,
  ArrowLeft,
  FolderGit2,
  GitBranch,
  GitFork,
  MoreHorizontal,
  Plus,
  Search,
  Settings,
  Users,
  X,
} from "lucide-react";
import { useMemo, useState } from "react";
import { Link, useParams } from "react-router-dom";
import { EmptyState } from "@/components/EmptyState";
import { ErrorState } from "@/components/FeedbackState";
import { NewProjectDialog } from "@/components/QuickCreateDialogs";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import {
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuItem,
  DropdownMenuTrigger,
} from "@/components/ui/dropdown-menu";
import { Input } from "@/components/ui/input";
import { useGroup } from "@/lib/queries";
import {
  formatProvisioningState,
  formatRole,
  relativeTime,
  roleTone,
} from "@/lib/utils";

export function GroupPage() {
  const { groupSlug = "" } = useParams();
  const { data, isLoading, error, refetch } = useGroup(groupSlug);
  const [query, setQuery] = useState("");
  const [newProjectOpen, setNewProjectOpen] = useState(false);

  const projects = data?.projects ?? [];
  const filtered = useMemo(() => {
    const needle = query.trim().toLowerCase();
    if (!needle) return projects;
    return projects.filter(
      (project) =>
        project.name.toLowerCase().includes(needle) ||
        project.slug.toLowerCase().includes(needle) ||
        project.description.toLowerCase().includes(needle)
    );
  }, [projects, query]);

  if (isLoading) {
    return (
      <div className="space-y-6">
        <div className="h-24 rounded-xl bg-elevated" />
        <div className="grid gap-4 md:grid-cols-2 xl:grid-cols-3">
          {[1, 2, 3].map((key) => (
            <div key={key} className="h-44 rounded-xl bg-elevated" />
          ))}
        </div>
      </div>
    );
  }

  if (error || !data) {
    return (
      <ErrorState
        title="Group not found"
        description="It may be private, or the link may be wrong."
        onRetry={() => void refetch()}
        action={
          <Button asChild variant="secondary">
            <Link to="/groups">Back to groups</Link>
          </Button>
        }
      />
    );
  }

  const { group } = data;
  const hasManageMenu = Boolean(group.role || group.canManage);

  return (
    <div className="space-y-6">
      <header className="flex flex-col justify-between gap-4 border-b border-line pb-5 sm:flex-row sm:items-end">
        <div className="min-w-0">
          <Link
            to="/groups"
            className="mb-2 inline-flex min-h-9 items-center gap-1.5 text-xs font-medium text-muted transition-colors hover:text-ink"
          >
            <ArrowLeft className="size-3.5" strokeWidth={1.5} />
            Groups
          </Link>
          <div className="flex min-w-0 flex-wrap items-center gap-2.5">
            <h1 className="truncate text-2xl font-medium tracking-[-0.02em] text-ink">
              {group.name}
            </h1>
            {group.archivedAt ? (
              <Badge tone="red">
                <Archive className="size-3" strokeWidth={1.5} />
                Archived
              </Badge>
            ) : null}
            {group.personal ? <Badge tone="outline">Personal</Badge> : null}
            {group.role ? (
              <Badge tone={roleTone(group.role)}>
                {formatRole(group.role)}
              </Badge>
            ) : null}
          </div>
          <p className="mt-1 text-sm text-muted">
            <span className="font-mono text-xs text-faint">{group.slug}</span>
            {group.description ? ` · ${group.description}` : ""}
          </p>
        </div>

        <div className="flex shrink-0 flex-wrap items-center gap-2">
          {group.canCreateProject && !group.archivedAt ? (
            <>
              <Button asChild variant="secondary">
                <Link to={`/groups/${group.slug}/projects/import`}>
                  <GitFork className="size-4" strokeWidth={1.5} />
                  Import repo
                </Link>
              </Button>
              <Button variant="primary" onClick={() => setNewProjectOpen(true)}>
                <Plus className="size-4" strokeWidth={1.5} />
                New project
              </Button>
            </>
          ) : null}

          {hasManageMenu ? (
            <DropdownMenu>
              <DropdownMenuTrigger asChild>
                <Button
                  variant="secondary"
                  size="icon"
                  aria-label="Group options"
                  title="Group options"
                >
                  <MoreHorizontal className="size-4" strokeWidth={1.5} />
                </Button>
              </DropdownMenuTrigger>
              <DropdownMenuContent align="end">
                {group.role ? (
                  <DropdownMenuItem asChild>
                    <Link to={`/groups/${group.slug}/members`}>
                      <Users className="size-4" strokeWidth={1.5} />
                      Members
                    </Link>
                  </DropdownMenuItem>
                ) : null}
                {group.canManage ? (
                  <DropdownMenuItem asChild>
                    <Link to={`/groups/${group.slug}/settings`}>
                      <Settings className="size-4" strokeWidth={1.5} />
                      Group settings
                    </Link>
                  </DropdownMenuItem>
                ) : null}
              </DropdownMenuContent>
            </DropdownMenu>
          ) : null}
        </div>
      </header>

      <section className="space-y-4">
        <div className="flex flex-wrap items-center justify-between gap-3">
          <div className="flex items-baseline gap-2.5">
            <h2 className="text-[15px] font-medium text-ink">Projects</h2>
            <span className="font-mono text-xs tabular-nums text-faint">
              {filtered.length}
              {query.trim() ? ` of ${projects.length}` : ""}
            </span>
          </div>

          {projects.length > 3 ? (
            <div className="relative w-full sm:w-72">
              <Search
                className="pointer-events-none absolute left-3.5 top-1/2 size-4 -translate-y-1/2 text-faint"
                strokeWidth={1.5}
              />
              <Input
                value={query}
                onChange={(event) => setQuery(event.target.value)}
                placeholder="Filter projects"
                className="pl-10 pr-11"
                aria-label="Filter projects"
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
        </div>

        {projects.length === 0 ? (
          <EmptyState
            icon={FolderGit2}
            title="No projects yet"
            description="Projects hold a Git repository, issues, merge requests, and member access."
            action={
              group.canCreateProject && !group.archivedAt ? (
                <Button
                  variant="primary"
                  onClick={() => setNewProjectOpen(true)}
                >
                  <Plus className="size-4" strokeWidth={1.5} />
                  Create first project
                </Button>
              ) : null
            }
          />
        ) : filtered.length === 0 ? (
          <EmptyState
            icon={Search}
            title="No matching projects"
            description="Try a shorter search term or clear your filter."
            action={
              <Button variant="secondary" onClick={() => setQuery("")}>
                Clear filter
              </Button>
            }
          />
        ) : (
          <div className="grid gap-4 md:grid-cols-2 xl:grid-cols-3">
            {filtered.map((project) => (
              <Link
                key={project.id}
                to={`/groups/${group.slug}/${project.slug}`}
                className="group flex flex-col rounded-xl border border-line bg-surface p-5 shadow-card transition-colors hover:border-line-strong"
              >
                <div className="flex items-start justify-between gap-3">
                  <div className="flex min-w-0 items-center gap-2.5">
                    <FolderGit2
                      className="size-4 shrink-0 text-faint"
                      strokeWidth={1.5}
                    />
                    <h3 className="truncate text-[15px] font-medium text-ink group-hover:text-accent">
                      {project.name}
                    </h3>
                  </div>
                  <div className="flex shrink-0 items-center gap-1.5">
                    {project.archivedAt ? (
                      <Badge tone="red">Archived</Badge>
                    ) : null}
                    {project.provisioningState !== "ready" ? (
                      <Badge
                        tone={
                          project.provisioningState === "failed"
                            ? "red"
                            : "accent"
                        }
                      >
                        {formatProvisioningState(project.provisioningState)}
                      </Badge>
                    ) : null}
                  </div>
                </div>
                <p className="mt-1 font-mono text-xs text-faint">
                  {group.slug}/{project.slug}
                </p>
                <p className="mt-3 line-clamp-2 min-h-10 text-[13px] leading-5 text-muted">
                  {project.description || "No description"}
                </p>
                <div className="mt-4 flex items-center justify-between border-t border-line pt-3 text-xs text-faint">
                  <span className="flex items-center gap-1.5 font-mono">
                    <GitBranch className="size-3.5" strokeWidth={1.5} />
                    {project.defaultBranch}
                  </span>
                  <span className="tabular-nums">
                    Updated {relativeTime(project.updatedAt)}
                  </span>
                </div>
              </Link>
            ))}
          </div>
        )}
      </section>

      <NewProjectDialog
        open={newProjectOpen}
        onOpenChange={setNewProjectOpen}
        defaultGroupSlug={group.slug}
      />
    </div>
  );
}
