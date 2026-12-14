import { useMutation, useQueryClient } from "@tanstack/react-query";
import {
  AlertTriangle,
  Archive,
  CircleDot,
  FolderGit2,
  GitBranch,
  GitPullRequest,
  Kanban,
  Loader2,
  Lock,
  Settings,
  Tag,
  Users,
} from "lucide-react";
import { useEffect, useState } from "react";
import {
  Link,
  NavLink,
  Outlet,
  useOutletContext,
  useParams,
} from "react-router-dom";
import { CloneDialog } from "@/components/CloneDialog";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { api, errorMessage } from "@/lib/api";
import { useMe, useProject, useProjectImport } from "@/lib/queries";
import type { ProjectPageResponse } from "@/lib/types";
import { cn, formatRole, roleTone } from "@/lib/utils";

export function useProjectContext(): ProjectPageResponse {
  return useOutletContext<ProjectPageResponse>();
}

function tabClass({ isActive }: { isActive: boolean }) {
  return cn(
    "relative flex h-11 shrink-0 items-center gap-2 px-3.5 text-sm font-medium text-muted transition-colors hover:text-ink",
    isActive &&
      "text-ink after:absolute after:inset-x-2 after:bottom-0 after:h-0.5 after:rounded-full after:bg-accent"
  );
}

export function ProjectLayout() {
  const { groupSlug = "", projectSlug = "" } = useParams();
  const { data, isLoading, error } = useProject(groupSlug, projectSlug);
  const me = useMe();
  const projectImport = useProjectImport(
    groupSlug,
    projectSlug,
    Boolean(data?.canReadGit)
  );
  const latestImport = projectImport.data?.import ?? data?.latestImport ?? null;
  const importActive =
    latestImport?.status === "pending" || latestImport?.status === "importing";
  const [cloneOpen, setCloneOpen] = useState(false);
  const queryClient = useQueryClient();
  const [retryError, setRetryError] = useState<string | null>(null);

  useEffect(() => {
    if (latestImport?.status !== "ready") return;
    void queryClient.invalidateQueries({
      queryKey: ["project", groupSlug, projectSlug],
    });
  }, [latestImport?.status, groupSlug, projectSlug, queryClient]);

  const retry = useMutation({
    mutationFn: () =>
      latestImport
        ? api.post(
            `/groups/${groupSlug}/projects/${projectSlug}/import/retry`,
            {
              depth: latestImport.depth ?? 1,
            }
          )
        : api.post(`/groups/${groupSlug}/projects/${projectSlug}/provision`),
    onSuccess: async () => {
      setRetryError(null);
      await Promise.all([
        queryClient.invalidateQueries({
          queryKey: ["project", groupSlug, projectSlug],
        }),
        queryClient.invalidateQueries({
          queryKey: ["project", groupSlug, projectSlug, "import"],
        }),
      ]);
    },
    onError: (cause) => setRetryError(errorMessage(cause)),
  });

  if (isLoading) {
    return (
      <div className="page-container space-y-5 py-6 sm:py-8">
        <div className="h-24 rounded-xl bg-elevated" />
        <div className="h-11 rounded-lg bg-elevated" />
        <div className="h-64 rounded-xl bg-elevated" />
      </div>
    );
  }

  if (error || !data) {
    return (
      <div className="page-container py-8">
        <div className="rounded-xl border border-dashed border-line bg-surface/50 px-6 py-20 text-center">
          <Lock className="mx-auto size-5 text-faint" strokeWidth={1.5} />
          <h1 className="mt-3 text-base font-medium text-ink">
            Project not found
          </h1>
          <p className="mt-1 text-sm text-muted">
            It may be private, archived, or the link may be wrong
          </p>
          <Button asChild variant="secondary" className="mt-5">
            <Link to="/groups">Back to groups</Link>
          </Button>
        </div>
      </div>
    );
  }

  const { project, group } = data;

  return (
    <div className="flex min-h-full flex-col">
      <header className="sticky top-0 z-20 border-b border-line bg-surface">
        <div className="page-container flex items-center justify-between gap-4 py-3">
          <div className="flex min-w-0 items-center gap-2">
            <Link
              to={`/groups/${group.slug}`}
              className="max-w-[34%] truncate font-mono text-xs text-muted transition-colors hover:text-ink"
            >
              {group.slug}
            </Link>
            <span className="text-faint">/</span>
            <h1 className="min-w-0 truncate text-lg font-medium tracking-[-0.015em] text-ink">
              {project.name}
            </h1>
            {project.archivedAt ? (
              <Badge tone="red">
                <Archive className="size-3" strokeWidth={1.5} />
                Archived
              </Badge>
            ) : null}
            {project.role ? (
              <Badge tone={roleTone(project.role)}>
                {formatRole(project.role)}
              </Badge>
            ) : null}
          </div>

          <div className="flex shrink-0 items-center gap-2">
            {data.canReadGit ? (
              <Button variant="secondary" onClick={() => setCloneOpen(true)}>
                <GitBranch className="size-4" strokeWidth={1.5} />
                Clone
              </Button>
            ) : null}
            {data.canManageSettings ? (
              <Button asChild variant="ghost">
                <Link to={`/groups/${group.slug}/${project.slug}/settings`}>
                  <Settings className="size-4" strokeWidth={1.5} />
                  <span className="hidden sm:inline">Settings</span>
                </Link>
              </Button>
            ) : null}
          </div>
        </div>

        <nav
          aria-label="Project sections"
          className="page-container flex items-center gap-1 overflow-x-auto"
        >
          <NavLink to="." end className={tabClass}>
            <FolderGit2 className="size-4" strokeWidth={1.5} />
            Overview
          </NavLink>
          {data.canReadGit ? (
            <NavLink to="repository" className={tabClass}>
              <GitBranch className="size-4" strokeWidth={1.5} />
              Repository
            </NavLink>
          ) : null}
          <NavLink to="issues" className={tabClass}>
            <CircleDot className="size-4" strokeWidth={1.5} />
            Issues
            <span className="font-mono text-xs tabular-nums text-faint">
              {data.project.openIssues}
            </span>
          </NavLink>
          <NavLink to="boards" className={tabClass}>
            <Kanban className="size-4" strokeWidth={1.5} />
            Board
          </NavLink>
          {data.canReadGit ? (
            <NavLink to="merge_requests" className={tabClass}>
              <GitPullRequest className="size-4" strokeWidth={1.5} />
              Merge requests
              <span className="font-mono text-xs tabular-nums text-faint">
                {data.project.openMergeRequests}
              </span>
            </NavLink>
          ) : null}
          <NavLink to="releases" className={tabClass}>
            <Tag className="size-4" strokeWidth={1.5} />
            Releases
          </NavLink>
          <NavLink to="members" className={tabClass}>
            <Users className="size-4" strokeWidth={1.5} />
            Members
          </NavLink>
        </nav>
      </header>

      <div className="page-container flex min-h-0 flex-1 flex-col py-6 sm:py-8">
        {me.data?.artifactsFake ? (
          <p className="mb-5 rounded-xl border border-accent/25 bg-accent-soft px-4 py-3 text-[13px] text-accent-strong">
            Demo mode is active — repository files are stored in memory
          </p>
        ) : null}

        {me.data &&
        !me.data.artifactsFake &&
        project.artifactsRemote?.includes("fake-artifacts.local") ? (
          <p className="mb-5 rounded-xl border border-accent/25 bg-accent-soft px-4 py-3 text-[13px] text-accent-strong">
            This repository was created in demo mode.{" "}
            <Link to="settings" className="font-medium underline">
              Re-import from settings
            </Link>{" "}
            to load the real source.
          </p>
        ) : null}

        {project.provisioningState !== "ready" ? (
          <div className="mb-5 flex flex-col justify-between gap-3 rounded-xl border border-accent/25 bg-accent-soft px-4 py-3.5 sm:flex-row sm:items-center">
            <div className="flex items-start gap-3">
              <AlertTriangle
                className="mt-0.5 size-4 shrink-0 text-accent"
                strokeWidth={1.5}
              />
              <div>
                <p className="text-sm font-medium text-accent-strong">
                  {importActive
                    ? "Importing repository"
                    : latestImport?.status === "failed"
                      ? "Repository import failed"
                      : project.provisioningState === "failed"
                        ? "Repository setup failed"
                        : "Preparing repository"}
                </p>
                <p className="mt-0.5 text-[13px] leading-5 text-accent-strong/85">
                  {importActive
                    ? `Copying ${latestImport!.externalRepo} from the provider. This page updates automatically.`
                    : latestImport?.status === "failed"
                      ? latestImport.error ||
                        "The provider import did not complete."
                      : project.provisioningError ||
                        "Setting up Git storage for this project."}
                </p>
                {retryError ? (
                  <p className="mt-1 text-xs text-red">{retryError}</p>
                ) : null}
              </div>
            </div>
            {data.canManageSettings && !importActive ? (
              <Button
                variant="secondary"
                onClick={() => retry.mutate()}
                disabled={retry.isPending}
              >
                {retry.isPending ? (
                  <Loader2 className="size-4 animate-spin" />
                ) : null}
                {latestImport ? "Retry import" : "Retry setup"}
              </Button>
            ) : null}
          </div>
        ) : null}

        {project.archivedAt ? (
          <p className="mb-5 rounded-xl border border-red/25 bg-red-soft px-4 py-3 text-[13px] text-red">
            This project is archived and read-only. Restore it in settings to
            make changes.
          </p>
        ) : null}

        <div className="flex min-h-0 flex-1 flex-col">
          <Outlet context={data} />
        </div>
      </div>

      <CloneDialog
        open={cloneOpen}
        onOpenChange={setCloneOpen}
        groupSlug={groupSlug}
        projectSlug={projectSlug}
        defaultBranch={project.defaultBranch}
        canWrite={data.canWriteGit}
        ready={project.provisioningState === "ready"}
      />
    </div>
  );
}
