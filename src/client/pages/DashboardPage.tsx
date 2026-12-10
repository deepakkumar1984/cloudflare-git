import {
  ArrowUpRight,
  CircleDot,
  FolderGit2,
  GitPullRequest,
  Plus,
  Users,
} from "lucide-react";
import { useState } from "react";
import { Link } from "react-router-dom";
import { ActivityFeed } from "@/components/ActivityFeed";
import { EmptyState } from "@/components/EmptyState";
import { ErrorState, ListSkeleton } from "@/components/FeedbackState";
import { PageHeader } from "@/components/PageHeader";
import {
  NewGroupDialog,
  NewProjectDialog,
} from "@/components/QuickCreateDialogs";
import { Button } from "@/components/ui/button";
import { Card, CardContent, CardHeader, CardTitle } from "@/components/ui/card";
import {
  Dialog,
  DialogContent,
  DialogHeader,
  DialogTitle,
} from "@/components/ui/dialog";
import { useDashboard, useMe } from "@/lib/queries";
import { cn, relativeTime } from "@/lib/utils";

type WorkTab = "all" | "issues" | "reviews";

export function DashboardPage() {
  const me = useMe();
  const dashboard = useDashboard();
  const [workTab, setWorkTab] = useState<WorkTab>("all");
  const [newProjectOpen, setNewProjectOpen] = useState(false);
  const [newGroupOpen, setNewGroupOpen] = useState(false);
  const [activityModalOpen, setActivityModalOpen] = useState(false);
  const [workModalOpen, setWorkModalOpen] = useState(false);

  const data = dashboard.data;
  const groups = me.data?.groups ?? [];
  const personal = groups.find((group) => group.personal);
  const recentProjects = data?.recentProjects ?? [];
  const assigned = data?.assignedIssues ?? [];
  const reviews = data?.reviewRequests ?? [];
  const activity = data?.activity ?? [];

  const allWork = [
    ...assigned.map((issue) => ({
      kind: "issue" as const,
      key: `issue-${issue.groupSlug}-${issue.projectSlug}-${issue.iid}`,
      to: `/groups/${issue.groupSlug}/${issue.projectSlug}/issues/${issue.iid}`,
      title: issue.title,
      meta: `${issue.groupSlug}/${issue.projectSlug}#${issue.iid}`,
      updatedAt: issue.updatedAt,
    })),
    ...reviews.map((mr) => ({
      kind: "review" as const,
      key: `mr-${mr.groupSlug}-${mr.projectSlug}-${mr.iid}`,
      to: `/groups/${mr.groupSlug}/${mr.projectSlug}/merge_requests/${mr.iid}`,
      title: mr.title,
      meta: `Review · ${mr.groupSlug}/${mr.projectSlug}!${mr.iid}`,
      updatedAt: mr.updatedAt,
    })),
  ];

  const filteredWork =
    workTab === "issues"
      ? allWork.filter((item) => item.kind === "issue")
      : workTab === "reviews"
        ? allWork.filter((item) => item.kind === "review")
        : allWork;

  const visibleWork = filteredWork.slice(0, 5);
  const visibleProjects = recentProjects.slice(0, 4);
  const visibleActivity = activity.slice(0, 6);

  return (
    <div className="space-y-6">
      <PageHeader
        title="Dashboard"
        description="Your open work, pending reviews, and recent project updates"
        actions={
          <>
            <Button variant="secondary" onClick={() => setNewGroupOpen(true)}>
              <Users className="size-4" strokeWidth={1.5} />
              New group
            </Button>
            {groups.length > 0 ? (
              <Button variant="primary" onClick={() => setNewProjectOpen(true)}>
                <Plus className="size-4" strokeWidth={1.5} />
                New project
              </Button>
            ) : null}
          </>
        }
      />

      {dashboard.error ? (
        <ErrorState
          title="Could not load dashboard"
          description="Check your connection and try again."
          onRetry={() => void dashboard.refetch()}
        />
      ) : (
        <>
          <section
            aria-label="Summary"
            className="grid grid-cols-2 divide-y divide-line overflow-hidden rounded-xl border border-line bg-surface shadow-card sm:grid-cols-4 sm:divide-x sm:divide-y-0"
          >
            {[
              {
                label: "Assigned issues",
                value: assigned.length,
                onClick: () => setWorkTab("issues"),
              },
              {
                label: "Review requests",
                value: reviews.length,
                onClick: () => setWorkTab("reviews"),
              },
              {
                label: "Recent projects",
                value: recentProjects.length,
                to: "/groups",
              },
              {
                label: "Groups",
                value: groups.length,
                to: "/groups",
              },
            ].map((stat) => {
              const inner = (
                <>
                  <p className="text-xs font-medium text-muted">{stat.label}</p>
                  <p className="mt-2 text-3xl font-medium leading-none tabular-nums tracking-[-0.02em] text-ink">
                    {dashboard.isLoading ? "—" : stat.value}
                  </p>
                </>
              );
              if (stat.to) {
                return (
                  <Link
                    key={stat.label}
                    to={stat.to}
                    className="block px-6 py-5 transition-colors hover:bg-elevated/50"
                  >
                    {inner}
                  </Link>
                );
              }
              return (
                <button
                  key={stat.label}
                  type="button"
                  onClick={stat.onClick}
                  className="block w-full px-6 py-5 text-left transition-colors hover:bg-elevated/50"
                >
                  {inner}
                </button>
              );
            })}
          </section>

          <div className="grid gap-6 xl:grid-cols-[minmax(0,1.55fr)_minmax(340px,0.85fr)]">
            <div className="min-w-0 space-y-6">
              <Card className="overflow-hidden">
                <CardHeader className="flex flex-wrap items-center justify-between gap-3 py-3">
                  <div className="flex items-center gap-2.5">
                    <CardTitle>My work</CardTitle>
                    <span className="font-mono text-xs tabular-nums text-faint">
                      {filteredWork.length}
                    </span>
                  </div>
                  <div className="inline-flex rounded-lg border border-line bg-elevated p-0.5">
                    {(
                      [
                        ["all", "All"],
                        ["issues", "Issues"],
                        ["reviews", "Reviews"],
                      ] as const
                    ).map(([value, label]) => (
                      <button
                        key={value}
                        type="button"
                        onClick={() => setWorkTab(value)}
                        className={cn(
                          "min-h-9 rounded-md px-3 text-xs font-medium transition-colors",
                          workTab === value
                            ? "bg-surface text-ink shadow-card"
                            : "text-muted hover:text-ink"
                        )}
                      >
                        {label}
                      </button>
                    ))}
                  </div>
                </CardHeader>

                {dashboard.isLoading ? (
                  <div className="divide-y divide-line">
                    {[1, 2, 3].map((key) => (
                      <div key={key} className="px-6 py-4">
                        <div className="h-4 w-64 rounded bg-elevated" />
                        <div className="mt-2 h-3 w-40 rounded bg-elevated" />
                      </div>
                    ))}
                  </div>
                ) : visibleWork.length === 0 ? (
                  <div className="px-6 py-10 text-center">
                    <p className="text-sm font-medium text-ink">
                      All caught up
                    </p>
                    <p className="mt-1 text-[13px] text-muted">
                      {workTab === "issues"
                        ? "No open issues are assigned to you"
                        : workTab === "reviews"
                          ? "No merge requests are waiting for your review"
                          : "Assigned issues and review requests appear here"}
                    </p>
                  </div>
                ) : (
                  <>
                    <div className="divide-y divide-line">
                      {visibleWork.map((item) => (
                        <Link
                          key={item.key}
                          to={item.to}
                          className="group flex min-h-14 items-center gap-3 px-6 py-3 transition-colors hover:bg-elevated/60"
                        >
                          {item.kind === "issue" ? (
                            <CircleDot
                              className="size-4 shrink-0 text-accent"
                              strokeWidth={1.5}
                            />
                          ) : (
                            <GitPullRequest
                              className="size-4 shrink-0 text-blue"
                              strokeWidth={1.5}
                            />
                          )}
                          <div className="min-w-0 flex-1">
                            <p className="truncate text-sm font-medium text-ink">
                              {item.title}
                            </p>
                            <p className="mt-0.5 truncate font-mono text-xs tabular-nums text-faint">
                              {item.meta}
                            </p>
                          </div>
                          <span className="hidden shrink-0 text-xs tabular-nums text-faint sm:block">
                            {relativeTime(item.updatedAt)}
                          </span>
                          <ArrowUpRight
                            className="size-4 shrink-0 text-faint opacity-0 transition-opacity group-hover:opacity-100"
                            strokeWidth={1.5}
                          />
                        </Link>
                      ))}
                    </div>
                    {filteredWork.length > visibleWork.length ? (
                      <div className="border-t border-line bg-canvas/50 px-6 py-2">
                        <Button
                          variant="ghost"
                          className="w-full"
                          onClick={() => setWorkModalOpen(true)}
                        >
                          Show all {filteredWork.length} items
                        </Button>
                      </div>
                    ) : null}
                  </>
                )}
              </Card>

              <section>
                <div className="mb-3 flex items-center justify-between">
                  <h2 className="text-[15px] font-medium text-ink">
                    Recent projects
                  </h2>
                  <Link
                    to="/groups"
                    className="inline-flex min-h-11 items-center text-[13px] font-medium text-accent hover:underline"
                  >
                    All groups
                  </Link>
                </div>

                {dashboard.isLoading ? (
                  <ListSkeleton rows={2} />
                ) : visibleProjects.length === 0 ? (
                  <EmptyState
                    icon={FolderGit2}
                    title="No projects yet"
                    description="Create a project to host code, track issues, and review changes."
                    action={
                      personal ? (
                        <Button
                          variant="primary"
                          onClick={() => setNewProjectOpen(true)}
                        >
                          <Plus className="size-4" strokeWidth={1.5} />
                          Create your first project
                        </Button>
                      ) : null
                    }
                  />
                ) : (
                  <div className="grid gap-3.5 sm:grid-cols-2">
                    {visibleProjects.map((project) => (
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
                          <p className="min-w-0 flex-1 truncate text-sm font-medium text-ink group-hover:text-accent">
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
                        <p className="mt-2 line-clamp-2 text-[13px] leading-5 text-muted">
                          {project.description || "No description"}
                        </p>
                        <p className="mt-auto pt-2.5 text-xs tabular-nums text-faint">
                          Updated {relativeTime(project.updatedAt)}
                        </p>
                      </Link>
                    ))}
                  </div>
                )}
              </section>
            </div>

            <aside className="min-w-0">
              <Card className="overflow-hidden">
                <CardHeader className="flex items-center justify-between py-3.5">
                  <CardTitle>Recent activity</CardTitle>
                  {activity.length > visibleActivity.length ? (
                    <button
                      type="button"
                      onClick={() => setActivityModalOpen(true)}
                      className="min-h-9 rounded-md px-2 text-xs font-medium text-accent hover:bg-accent-soft"
                    >
                      View all ({activity.length})
                    </button>
                  ) : null}
                </CardHeader>
                <CardContent className="p-0">
                  <ActivityFeed
                    activity={visibleActivity}
                    emptyMessage="Activity across your projects appears here"
                  />
                </CardContent>
              </Card>
            </aside>
          </div>
        </>
      )}

      <NewGroupDialog open={newGroupOpen} onOpenChange={setNewGroupOpen} />
      <NewProjectDialog
        open={newProjectOpen}
        onOpenChange={setNewProjectOpen}
        defaultGroupSlug={personal?.slug}
      />

      <Dialog open={workModalOpen} onOpenChange={setWorkModalOpen}>
        <DialogContent className="max-w-2xl">
          <DialogHeader>
            <DialogTitle>All assigned work ({filteredWork.length})</DialogTitle>
          </DialogHeader>
          <div className="divide-y divide-line overflow-hidden rounded-xl border border-line">
            {filteredWork.map((item) => (
              <Link
                key={item.key}
                to={item.to}
                onClick={() => setWorkModalOpen(false)}
                className="flex min-h-14 items-center gap-3 px-4 py-3 transition-colors hover:bg-elevated/60"
              >
                {item.kind === "issue" ? (
                  <CircleDot
                    className="size-4 shrink-0 text-accent"
                    strokeWidth={1.5}
                  />
                ) : (
                  <GitPullRequest
                    className="size-4 shrink-0 text-blue"
                    strokeWidth={1.5}
                  />
                )}
                <div className="min-w-0 flex-1">
                  <p className="truncate text-sm font-medium text-ink">
                    {item.title}
                  </p>
                  <p className="mt-0.5 truncate font-mono text-xs text-faint">
                    {item.meta}
                  </p>
                </div>
                <span className="shrink-0 text-xs tabular-nums text-faint">
                  {relativeTime(item.updatedAt)}
                </span>
              </Link>
            ))}
          </div>
        </DialogContent>
      </Dialog>

      <Dialog open={activityModalOpen} onOpenChange={setActivityModalOpen}>
        <DialogContent className="max-w-2xl">
          <DialogHeader>
            <DialogTitle>Recent activity</DialogTitle>
          </DialogHeader>
          <div className="overflow-hidden rounded-xl border border-line">
            <ActivityFeed activity={activity} />
          </div>
        </DialogContent>
      </Dialog>
    </div>
  );
}
