import {
  ArrowUpRight,
  CircleDot,
  FolderGit2,
  GitPullRequest,
  Plus,
  UserRound,
  Users,
} from "lucide-react";
import { Link } from "react-router-dom";
import { ActivityFeed } from "@/components/ActivityFeed";
import { Badge } from "@/components/ui/badge";
import { Card, CardContent, CardHeader, CardTitle } from "@/components/ui/card";
import { Button } from "@/components/ui/button";
import { useDashboard, useMe } from "@/lib/queries";
import { relativeTime } from "@/lib/utils";

function EmptyLine({ children }: { children: React.ReactNode }) {
  return (
    <div className="rounded-xl border border-dashed border-line px-4 py-8 text-center text-[13px] text-muted">
      {children}
    </div>
  );
}

export function DashboardPage() {
  const me = useMe();
  const dashboard = useDashboard();
  const data = dashboard.data;
  const groups = me.data?.groups ?? [];
  const personal = groups.find((group) => group.personal);
  const recentProjects = data?.recentProjects ?? [];
  const assigned = data?.assignedIssues ?? [];
  const reviews = data?.reviewRequests ?? [];
  const activity = data?.activity ?? [];

  return (
    <div className="space-y-6">
      <header className="flex flex-wrap items-center justify-between gap-3">
        <div>
          <h1 className="text-xl font-medium tracking-[-0.015em] text-ink">
            Dashboard
          </h1>
          <p className="mt-1 text-[13px] text-muted">
            Assigned work, review requests, and recent activity
          </p>
        </div>
        <div className="flex flex-wrap items-center gap-2">
          {personal ? (
            <Button asChild variant="secondary" size="sm">
              <Link to={`/groups/${personal.slug}/projects/new`}>
                <Plus className="size-4" strokeWidth={1.5} />
                New project
              </Link>
            </Button>
          ) : null}
          <Button asChild variant="primary" size="sm">
            <Link to="/groups/new">
              <Users className="size-4" strokeWidth={1.5} />
              New group
            </Link>
          </Button>
        </div>
      </header>

      <section className="grid grid-cols-2 divide-y divide-line overflow-hidden rounded-xl border border-line bg-surface shadow-card sm:grid-cols-4 sm:divide-x sm:divide-y-0">
        {[
          { label: "Assigned issues", value: assigned.length },
          { label: "Review requests", value: reviews.length },
          { label: "Recent projects", value: recentProjects.length },
          { label: "Groups", value: groups.length },
        ].map((stat) => (
          <div key={stat.label} className="px-5 py-4">
            <p className="text-xs text-muted">{stat.label}</p>
            <p className="mt-2 text-[28px] font-medium leading-none tabular-nums tracking-[-0.02em] text-ink">
              {stat.value}
            </p>
          </div>
        ))}
      </section>

      <div className="grid gap-6 xl:grid-cols-[minmax(0,1.5fr)_minmax(320px,0.8fr)]">
        <div className="space-y-6">
          <section>
            <div className="mb-3 flex items-center justify-between">
              <h2 className="text-sm font-medium text-ink">My work</h2>
              <span className="font-mono text-xs tabular-nums text-faint">
                {assigned.length + reviews.length} open
              </span>
            </div>
            <div className="overflow-hidden rounded-xl border border-line bg-surface shadow-card">
              {assigned.length === 0 && reviews.length === 0 ? (
                <div className="px-5 py-10 text-center">
                  <p className="text-sm font-medium text-ink">
                    Nothing assigned
                  </p>
                  <p className="mt-1 text-[13px] text-muted">
                    Issues and review requests assigned to you appear here
                  </p>
                </div>
              ) : (
                <div className="divide-y divide-line">
                  {assigned.map((issue) => (
                    <Link
                      key={`issue-${issue.groupSlug}-${issue.projectSlug}-${issue.iid}`}
                      to={`/groups/${issue.groupSlug}/${issue.projectSlug}/issues/${issue.iid}`}
                      className="group flex items-center gap-3 px-4 py-3 transition-colors hover:bg-elevated/60"
                    >
                      <CircleDot
                        className="size-4 shrink-0 text-accent"
                        strokeWidth={1.5}
                      />
                      <div className="min-w-0 flex-1">
                        <p className="truncate text-sm font-medium text-ink">
                          {issue.title}
                        </p>
                        <p className="mt-0.5 truncate font-mono text-xs tabular-nums text-faint">
                          {issue.groupSlug}/{issue.projectSlug}#{issue.iid}
                        </p>
                      </div>
                      <span className="hidden shrink-0 text-xs tabular-nums text-faint sm:block">
                        {relativeTime(issue.updatedAt)}
                      </span>
                      <ArrowUpRight
                        className="size-4 shrink-0 text-faint opacity-0 transition-opacity group-hover:opacity-100"
                        strokeWidth={1.5}
                      />
                    </Link>
                  ))}
                  {reviews.map((mr) => (
                    <Link
                      key={`mr-${mr.groupSlug}-${mr.projectSlug}-${mr.iid}`}
                      to={`/groups/${mr.groupSlug}/${mr.projectSlug}/merge_requests/${mr.iid}`}
                      className="group flex items-center gap-3 px-4 py-3 transition-colors hover:bg-elevated/60"
                    >
                      <GitPullRequest
                        className="size-4 shrink-0 text-blue"
                        strokeWidth={1.5}
                      />
                      <div className="min-w-0 flex-1">
                        <p className="truncate text-sm font-medium text-ink">
                          {mr.title}
                        </p>
                        <p className="mt-0.5 truncate font-mono text-xs tabular-nums text-faint">
                          Review · {mr.groupSlug}/{mr.projectSlug}!{mr.iid}
                        </p>
                      </div>
                      <span className="hidden shrink-0 text-xs tabular-nums text-faint sm:block">
                        {relativeTime(mr.updatedAt)}
                      </span>
                      <ArrowUpRight
                        className="size-4 shrink-0 text-faint opacity-0 transition-opacity group-hover:opacity-100"
                        strokeWidth={1.5}
                      />
                    </Link>
                  ))}
                </div>
              )}
            </div>
          </section>

          <section>
            <div className="mb-3 flex items-center justify-between">
              <h2 className="text-sm font-medium text-ink">Recent projects</h2>
              <Link
                to="/groups"
                className="text-xs font-medium text-accent hover:underline"
              >
                Browse groups
              </Link>
            </div>
            {dashboard.isLoading ? (
              <div className="grid gap-3 sm:grid-cols-2">
                {[1, 2, 3, 4].map((key) => (
                  <div key={key} className="h-28 rounded-xl bg-elevated" />
                ))}
              </div>
            ) : recentProjects.length === 0 ? (
              <EmptyLine>
                No projects yet.{" "}
                {personal ? (
                  <Link
                    to={`/groups/${personal.slug}/projects/new`}
                    className="font-medium text-accent hover:underline"
                  >
                    Create your first project
                  </Link>
                ) : null}
              </EmptyLine>
            ) : (
              <div className="grid gap-3 sm:grid-cols-2">
                {recentProjects.map((project) => (
                  <Link
                    key={`${project.groupSlug}/${project.slug}`}
                    to={`/groups/${project.groupSlug}/${project.slug}`}
                    className="group flex flex-col rounded-xl border border-line bg-surface p-4 shadow-card transition-colors hover:border-line-strong"
                  >
                    <div className="flex items-center gap-2">
                      <FolderGit2
                        className="size-4 shrink-0 text-faint"
                        strokeWidth={1.5}
                      />
                      <p className="min-w-0 flex-1 truncate text-sm font-medium text-ink">
                        {project.name}
                      </p>
                      <ArrowUpRight
                        className="size-4 shrink-0 text-faint opacity-0 transition-opacity group-hover:opacity-100"
                        strokeWidth={1.5}
                      />
                    </div>
                    <p className="mt-1 truncate font-mono text-xs text-faint">
                      {project.groupSlug}/{project.slug}
                    </p>
                    <p className="mt-2 line-clamp-2 min-h-10 text-[13px] leading-5 text-muted">
                      {project.description || "No description"}
                    </p>
                    <p className="mt-3 text-xs tabular-nums text-faint">
                      Updated {relativeTime(project.updatedAt)}
                    </p>
                  </Link>
                ))}
              </div>
            )}
          </section>
        </div>

        <aside className="space-y-6">
          <Card>
            <CardHeader>
              <CardTitle>Activity</CardTitle>
            </CardHeader>
            <CardContent className="p-0">
              <ActivityFeed
                activity={activity}
                emptyMessage="Activity across your projects appears here"
              />
            </CardContent>
          </Card>

          <Card className="overflow-hidden">
            <CardHeader>
              <CardTitle>Your groups</CardTitle>
            </CardHeader>
            <CardContent className="space-y-0.5 p-2">
              {groups.slice(0, 6).map((group) => (
                <Link
                  key={group.id}
                  to={`/groups/${group.slug}`}
                  className="flex items-center gap-2.5 rounded-lg px-3 py-2 transition-colors hover:bg-elevated"
                >
                  {group.personal ? (
                    <UserRound
                      className="size-4 shrink-0 text-faint"
                      strokeWidth={1.5}
                    />
                  ) : (
                    <Users
                      className="size-4 shrink-0 text-faint"
                      strokeWidth={1.5}
                    />
                  )}
                  <div className="min-w-0 flex-1">
                    <p className="truncate text-[13px] font-medium text-ink">
                      {group.name}
                    </p>
                    <p className="truncate font-mono text-xs text-faint">
                      {group.slug}
                    </p>
                  </div>
                  {group.role ? (
                    <Badge tone={group.role === "owner" ? "accent" : "neutral"}>
                      {group.role}
                    </Badge>
                  ) : null}
                </Link>
              ))}
              {groups.length === 0 ? (
                <p className="px-3 py-6 text-center text-[13px] text-muted">
                  No groups yet
                </p>
              ) : null}
            </CardContent>
          </Card>
        </aside>
      </div>
    </div>
  );
}
