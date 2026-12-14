import { useQueryClient } from "@tanstack/react-query";
import {
  ArrowUpRight,
  BookOpen,
  Check,
  Clipboard,
  GitBranch,
  GitFork,
  Loader2,
  Lock,
  Maximize2,
} from "lucide-react";
import { useEffect, useState } from "react";
import { Link, useParams } from "react-router-dom";
import { ActivityFeed } from "@/components/ActivityFeed";
import { EmptyState } from "@/components/EmptyState";
import { Markdown } from "@/components/Markdown";
import { Avatar } from "@/components/ui/avatar";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { Card, CardContent, CardHeader, CardTitle } from "@/components/ui/card";
import {
  Dialog,
  DialogContent,
  DialogHeader,
  DialogTitle,
} from "@/components/ui/dialog";
import {
  useProjectActivity,
  useProjectImport,
  useRepositoryReadme,
} from "@/lib/queries";
import { GIT_PROVIDER_LABELS } from "@shared/constants";
import {
  copyText,
  dateTime,
  formatProvisioningState,
  formatVisibility,
  relativeTime,
} from "@/lib/utils";
import { useProjectContext } from "./ProjectLayout";

export function ProjectOverviewPage() {
  const { groupSlug = "", projectSlug = "" } = useParams();
  const { project, canReadGit } = useProjectContext();
  const queryClient = useQueryClient();
  const readme = useRepositoryReadme(groupSlug, projectSlug, canReadGit);
  const activity = useProjectActivity(groupSlug, projectSlug, 1, 12);
  const projectImport = useProjectImport(groupSlug, projectSlug, canReadGit);
  const [copied, setCopied] = useState(false);
  const [readmeModalOpen, setReadmeModalOpen] = useState(false);
  const [activityModalOpen, setActivityModalOpen] = useState(false);

  const base = `/groups/${groupSlug}/${projectSlug}`;
  const empty = project.branches === 0 && project.provisioningState === "ready";
  const imported = projectImport.data?.import ?? null;
  const importActive =
    imported?.status === "pending" || imported?.status === "importing";
  const activityItems = activity.data?.activity ?? [];
  const visibleActivity = activityItems.slice(0, 5);

  useEffect(() => {
    if (imported?.status !== "ready") return;
    void queryClient.invalidateQueries({
      queryKey: ["project", groupSlug, projectSlug],
    });
    void queryClient.invalidateQueries({
      queryKey: ["repository", groupSlug, projectSlug],
    });
  }, [imported?.status, groupSlug, projectSlug, queryClient]);

  async function copyRemote() {
    if (!project.artifactsRemote) return;
    await copyText(project.artifactsRemote);
    setCopied(true);
    window.setTimeout(() => setCopied(false), 1500);
  }

  return (
    <div className="grid gap-6 xl:grid-cols-[minmax(0,1.45fr)_minmax(340px,0.75fr)]">
      <div className="min-w-0 space-y-6">
        {imported && (importActive || imported.status === "failed") ? (
          <div className="flex items-start gap-3 rounded-xl border border-accent/25 bg-accent-soft px-4 py-3.5">
            <span className="mt-0.5 flex size-8 shrink-0 items-center justify-center rounded-lg border border-accent/25 bg-surface text-accent">
              {importActive ? (
                <Loader2 className="size-4 animate-spin" />
              ) : (
                <GitFork className="size-4" strokeWidth={1.5} />
              )}
            </span>
            <div className="min-w-0">
              <p className="text-sm font-medium text-accent-strong">
                {importActive
                  ? `Importing from ${GIT_PROVIDER_LABELS[imported.provider]}`
                  : "Repository import failed"}
              </p>
              <p className="mt-0.5 text-[13px] leading-5 text-accent-strong/85">
                {importActive
                  ? `Copying ${imported.externalRepo}. This page updates automatically.`
                  : imported.error ||
                    "Open project settings to retry the import."}
              </p>
            </div>
          </div>
        ) : null}

        <section
          aria-label="Project metrics"
          className={
            canReadGit
              ? "grid grid-cols-3 divide-x divide-line overflow-hidden rounded-xl border border-line bg-surface shadow-card"
              : "grid grid-cols-1 overflow-hidden rounded-xl border border-line bg-surface shadow-card"
          }
        >
          {[
            {
              label: "Open issues",
              value: project.openIssues,
              to: `${base}/issues`,
            },
            ...(canReadGit
              ? [
                  {
                    label: "Merge requests",
                    value: project.openMergeRequests,
                    to: `${base}/merge_requests`,
                  },
                  {
                    label: "Branches",
                    value: project.branches,
                    to: `${base}/repository/branches`,
                  },
                ]
              : []),
          ].map((metric) => {
            const inner = (
              <>
                <div className="min-w-0 flex-1">
                  <p className="truncate text-xs font-medium text-muted">
                    {metric.label}
                  </p>
                  <p className="mt-2 text-3xl font-medium leading-none tabular-nums tracking-[-0.02em] text-ink">
                    {metric.value}
                  </p>
                </div>
                {metric.to ? (
                  <ArrowUpRight
                    className="size-4 shrink-0 text-faint opacity-0 transition-opacity group-hover:opacity-100"
                    strokeWidth={1.5}
                  />
                ) : null}
              </>
            );
            return metric.to ? (
              <Link
                key={metric.label}
                to={metric.to}
                className="group flex items-start justify-between gap-2 px-5 py-4 transition-colors hover:bg-elevated/50"
              >
                {inner}
              </Link>
            ) : (
              <div
                key={metric.label}
                className="flex items-start justify-between gap-2 px-5 py-4"
              >
                {inner}
              </div>
            );
          })}
        </section>

        {empty && canReadGit ? (
          <EmptyState
            icon={GitBranch}
            title="This repository is empty"
            description={
              <>
                Click <span className="font-medium text-ink">Clone</span> in the
                header, generate a write credential, and push your first commit
                to{" "}
                <code className="font-mono text-xs text-ink">
                  {project.defaultBranch}
                </code>
                .
              </>
            }
            action={
              <Button asChild variant="secondary">
                <Link to={`${base}/repository`}>
                  <GitBranch className="size-4" strokeWidth={1.5} />
                  Open repository
                </Link>
              </Button>
            }
          />
        ) : readme.data?.readme ? (
          <Card className="overflow-hidden">
            <CardHeader className="flex flex-wrap items-center justify-between gap-2 py-3">
              <CardTitle className="flex items-center gap-2 font-mono text-sm">
                <BookOpen className="size-4 text-muted" strokeWidth={1.5} />
                {readme.data.readme.path}
              </CardTitle>
              <div className="flex items-center gap-1">
                <Button
                  type="button"
                  variant="ghost"
                  onClick={() => setReadmeModalOpen(true)}
                >
                  <Maximize2 className="size-4" strokeWidth={1.5} />
                  Expand
                </Button>
                <Button asChild variant="ghost">
                  <Link
                    to={`${base}/repository/blob?${new URLSearchParams({
                      ref: project.defaultBranch,
                      path: readme.data.readme.path,
                    }).toString()}`}
                  >
                    View file
                  </Link>
                </Button>
              </div>
            </CardHeader>
            <CardContent className="max-h-[26rem] overflow-y-auto">
              <Markdown>{readme.data.readme.content}</Markdown>
            </CardContent>
          </Card>
        ) : canReadGit ? (
          <EmptyState
            icon={BookOpen}
            title="No README found"
            description="Add a README.md file on the default branch to document this project here."
            action={
              <Button asChild variant="secondary">
                <Link to={`${base}/repository`}>Browse repository files</Link>
              </Button>
            }
          />
        ) : null}
      </div>

      <aside className="min-w-0 space-y-6">
        <Card>
          <CardHeader className="flex items-center justify-between gap-2 py-4">
            <CardTitle>About</CardTitle>
            <div className="flex items-center gap-1.5">
              <Badge tone="outline">
                <Lock className="size-3" strokeWidth={1.5} />
                {formatVisibility(project.visibility)}
              </Badge>
              {canReadGit ? (
                <Badge
                  tone={
                    project.provisioningState === "ready" ? "green" : "accent"
                  }
                >
                  {formatProvisioningState(project.provisioningState)}
                </Badge>
              ) : null}
            </div>
          </CardHeader>
          <CardContent className="space-y-5">
            <p className="text-sm leading-6 text-muted">
              {project.description || "No description added yet."}
            </p>

            <dl className="grid grid-cols-2 gap-x-4 gap-y-3.5 border-t border-line pt-4 text-[13px]">
              <div>
                <dt className="text-xs text-faint">Owner</dt>
                <dd className="mt-1 text-ink">
                  {project.owner ? (
                    <Link
                      to={`${base}/members`}
                      className="inline-flex max-w-full items-center gap-1.5 hover:text-accent"
                    >
                      <Avatar
                        name={project.owner.name}
                        src={project.owner.image}
                        className="size-5 text-[10px]"
                      />
                      <span className="truncate font-medium">
                        {project.owner.name}
                      </span>
                      {(project.owners?.length ?? 0) > 1 ? (
                        <span className="text-faint">
                          +{(project.owners?.length ?? 1) - 1}
                        </span>
                      ) : null}
                    </Link>
                  ) : (
                    <span className="text-muted">—</span>
                  )}
                </dd>
              </div>
              <div>
                <dt className="text-xs text-faint">Default branch</dt>
                <dd className="mt-1 truncate font-mono text-ink">
                  {canReadGit ? (
                    <Link
                      to={`${base}/repository/branches`}
                      className="hover:text-accent"
                    >
                      {project.defaultBranch}
                    </Link>
                  ) : (
                    project.defaultBranch
                  )}
                </dd>
              </div>
              <div>
                <dt className="text-xs text-faint">Created</dt>
                <dd className="mt-1 text-ink">{dateTime(project.createdAt)}</dd>
              </div>
              <div>
                <dt className="text-xs text-faint">Last synced</dt>
                <dd className="mt-1 text-ink">
                  {project.lastSyncedAt
                    ? relativeTime(project.lastSyncedAt)
                    : "Not synced yet"}
                </dd>
              </div>
            </dl>

            {canReadGit && project.artifactsRemote ? (
              <div className="border-t border-line pt-4">
                <p className="text-xs text-faint">Git remote</p>
                <div className="mt-1.5 flex items-center gap-1.5 rounded-lg border border-line bg-canvas pl-3 pr-1">
                  <code className="min-w-0 flex-1 truncate py-2 font-mono text-xs text-muted">
                    {project.artifactsRemote}
                  </code>
                  <button
                    type="button"
                    onClick={copyRemote}
                    className="flex size-10 shrink-0 items-center justify-center rounded-md text-muted transition-colors hover:bg-surface hover:text-ink"
                    aria-label="Copy remote URL"
                    title="Copy remote URL"
                  >
                    {copied ? (
                      <Check className="size-4 text-green" strokeWidth={1.5} />
                    ) : (
                      <Clipboard className="size-4" strokeWidth={1.5} />
                    )}
                  </button>
                </div>
              </div>
            ) : null}
          </CardContent>
        </Card>

        <Card className="overflow-hidden">
          <CardHeader className="flex items-center justify-between py-3.5">
            <CardTitle>Recent activity</CardTitle>
            {activityItems.length > visibleActivity.length ? (
              <button
                type="button"
                onClick={() => setActivityModalOpen(true)}
                className="min-h-9 rounded-md px-2 text-xs font-medium text-accent hover:bg-accent-soft"
              >
                View all ({activityItems.length})
              </button>
            ) : null}
          </CardHeader>
          <CardContent className="p-0">
            <ActivityFeed
              activity={visibleActivity}
              emptyMessage="Project activity appears here"
              showProject={false}
            />
          </CardContent>
        </Card>
      </aside>

      {readme.data?.readme ? (
        <Dialog open={readmeModalOpen} onOpenChange={setReadmeModalOpen}>
          <DialogContent className="max-w-4xl">
            <DialogHeader>
              <DialogTitle className="font-mono">
                {readme.data.readme.path}
              </DialogTitle>
            </DialogHeader>
            <Markdown>{readme.data.readme.content}</Markdown>
          </DialogContent>
        </Dialog>
      ) : null}

      <Dialog open={activityModalOpen} onOpenChange={setActivityModalOpen}>
        <DialogContent className="max-w-2xl">
          <DialogHeader>
            <DialogTitle>Project activity</DialogTitle>
          </DialogHeader>
          <div className="overflow-hidden rounded-xl border border-line">
            <ActivityFeed activity={activityItems} showProject={false} />
          </div>
        </DialogContent>
      </Dialog>
    </div>
  );
}
