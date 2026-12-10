import {
  Archive,
  FolderGit2,
  GitBranch,
  GitFork,
  Plus,
  Settings,
  Users,
} from "lucide-react";
import { Link, useParams } from "react-router-dom";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { useGroup } from "@/lib/queries";
import { relativeTime, roleTone } from "@/lib/utils";

export function GroupPage() {
  const { groupSlug = "" } = useParams();
  const { data, isLoading, error } = useGroup(groupSlug);

  if (isLoading) {
    return (
      <div className="space-y-5">
        <div className="h-20 rounded-xl bg-elevated" />
        <div className="grid gap-4 md:grid-cols-2 xl:grid-cols-3">
          {[1, 2, 3].map((key) => (
            <div key={key} className="h-40 rounded-xl bg-elevated" />
          ))}
        </div>
      </div>
    );
  }

  if (error || !data) {
    return (
      <div className="rounded-xl border border-dashed border-line px-6 py-20 text-center">
        <Users className="mx-auto size-5 text-faint" strokeWidth={1.5} />
        <h1 className="mt-3 text-sm font-medium">Group not found</h1>
        <p className="mt-1 text-[13px] text-muted">
          It may be private, or the link may be wrong
        </p>
        <Button asChild variant="secondary" className="mt-4">
          <Link to="/groups">Back to groups</Link>
        </Button>
      </div>
    );
  }

  const { group, projects } = data;

  return (
    <div className="space-y-6">
      <header className="flex flex-col justify-between gap-3 border-b border-line pb-4 sm:flex-row sm:items-center">
        <div className="min-w-0">
          <div className="flex min-w-0 flex-wrap items-center gap-2">
            <h1 className="truncate text-xl font-medium tracking-[-0.015em] text-ink">
              {group.name}
            </h1>
            {group.archivedAt ? (
              <Badge tone="red">
                <Archive className="size-3" strokeWidth={1.5} />
                Archived
              </Badge>
            ) : null}
            {group.personal ? <Badge tone="outline">Personal</Badge> : null}
            <span className="font-mono text-xs text-faint">{group.slug}</span>
            {group.role ? (
              <Badge tone={roleTone(group.role)}>{group.role}</Badge>
            ) : null}
          </div>
          {group.description ? (
            <p className="mt-1 truncate text-[13px] text-muted">
              {group.description}
            </p>
          ) : null}
        </div>

        <div className="flex shrink-0 flex-wrap items-center gap-2">
          {group.role ? (
            <Button asChild variant="ghost" size="sm">
              <Link to={`/groups/${group.slug}/members`}>
                <Users className="size-4" strokeWidth={1.5} />
                Members
              </Link>
            </Button>
          ) : null}
          {group.canManage ? (
            <Button asChild variant="ghost" size="sm">
              <Link to={`/groups/${group.slug}/settings`}>
                <Settings className="size-4" strokeWidth={1.5} />
                Settings
              </Link>
            </Button>
          ) : null}
          {group.canCreateProject && !group.archivedAt ? (
            <>
              <Button asChild variant="secondary" size="sm">
                <Link to={`/groups/${group.slug}/projects/import`}>
                  <GitFork className="size-4" strokeWidth={1.5} />
                  Import repo
                </Link>
              </Button>
              <Button asChild variant="primary" size="sm">
                <Link to={`/groups/${group.slug}/projects/new`}>
                  <Plus className="size-4" strokeWidth={1.5} />
                  New project
                </Link>
              </Button>
            </>
          ) : null}
        </div>
      </header>

      <section>
        <div className="mb-3 flex items-center justify-between">
          <h2 className="text-sm font-medium text-ink">Projects</h2>
          <span className="font-mono text-xs tabular-nums text-faint">
            {projects.length} total
          </span>
        </div>

        {projects.length === 0 ? (
          <div className="rounded-xl border border-dashed border-line px-6 py-16 text-center">
            <FolderGit2
              className="mx-auto size-5 text-faint"
              strokeWidth={1.5}
            />
            <h3 className="mt-3 text-sm font-medium">No projects yet</h3>
            <p className="mx-auto mt-1 max-w-sm text-[13px] leading-5 text-muted">
              Projects hold a Git repository, issues, merge requests, and
              members
            </p>
            {group.canCreateProject && !group.archivedAt ? (
              <Button asChild variant="primary" size="sm" className="mt-4">
                <Link to={`/groups/${group.slug}/projects/new`}>
                  <Plus className="size-4" strokeWidth={1.5} />
                  Create the first project
                </Link>
              </Button>
            ) : null}
          </div>
        ) : (
          <div className="grid gap-4 md:grid-cols-2 xl:grid-cols-3">
            {projects.map((project) => (
              <Link
                key={project.id}
                to={`/groups/${group.slug}/${project.slug}`}
                className="group flex flex-col rounded-xl border border-line bg-surface p-5 shadow-card transition-colors hover:border-line-strong"
              >
                <div className="flex items-start justify-between gap-3">
                  <div className="flex min-w-0 items-center gap-2">
                    <FolderGit2
                      className="size-4 shrink-0 text-faint"
                      strokeWidth={1.5}
                    />
                    <h3 className="truncate text-sm font-medium text-ink">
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
                        {project.provisioningState}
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
    </div>
  );
}
