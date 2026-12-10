import {
  ArrowLeftRight,
  ArrowRight,
  FileDiff,
  GitBranch,
  GitCommit,
  GitPullRequest,
} from "lucide-react";
import { useEffect, useState } from "react";
import { Link, useParams, useSearchParams } from "react-router-dom";
import { DiffBrowser } from "@/components/DiffBrowser";
import { EmptyState } from "@/components/EmptyState";
import { RepositorySubNav } from "@/components/RepositorySubNav";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { api, qs } from "@/lib/api";
import { useRepository, useRepositoryCompare } from "@/lib/queries";
import type { MergeRequestPatchResponse } from "@/lib/types";
import { cn, relativeTime } from "@/lib/utils";
import { useProjectContext } from "./ProjectLayout";

export function RepositoryComparePage() {
  const { groupSlug = "", projectSlug = "" } = useParams();
  const context = useProjectContext();
  const [searchParams, setSearchParams] = useSearchParams();
  const [tab, setTab] = useState<"changes" | "commits">("changes");
  const basePath = `/groups/${groupSlug}/${projectSlug}`;
  const apiBase = `/groups/${groupSlug}/projects/${projectSlug}`;

  const repo = useRepository(groupSlug, projectSlug);
  const branches = repo.data?.branches ?? [];
  const defaultBranch =
    repo.data?.defaultBranch ?? context.project.defaultBranch;

  const baseParam = searchParams.get("base") || defaultBranch;
  const headParam = searchParams.get("head") || "";

  const fallbackHead =
    branches.find((item) => item.name !== baseParam)?.name ??
    branches[0]?.name ??
    "";
  const effectiveHead = headParam || fallbackHead;

  useEffect(() => {
    if (!headParam && fallbackHead && branches.length > 0) {
      setSearchParams(
        { base: baseParam, head: fallbackHead },
        { replace: true }
      );
    }
  }, [headParam, fallbackHead, baseParam, branches.length, setSearchParams]);

  const sameRef = Boolean(
    baseParam && effectiveHead && baseParam === effectiveHead
  );
  const compare = useRepositoryCompare(
    groupSlug,
    projectSlug,
    baseParam,
    effectiveHead,
    Boolean(baseParam && effectiveHead && !sameRef && branches.length > 0)
  );

  function setRefs(nextBase: string, nextHead: string) {
    setSearchParams({ base: nextBase, head: nextHead });
  }

  return (
    <div className="space-y-4">
      <RepositorySubNav
        groupSlug={groupSlug}
        projectSlug={projectSlug}
        branchCount={branches.length}
      />

      <div className="rounded-xl border border-line bg-surface p-4 shadow-card">
        <div className="flex flex-col gap-3 lg:flex-row lg:items-end lg:justify-between">
          <div className="grid flex-1 gap-3 sm:grid-cols-[minmax(0,1fr)_auto_minmax(0,1fr)] sm:items-end">
            <div className="space-y-1">
              <label
                htmlFor="compare-base"
                className="text-[11px] font-medium text-muted"
              >
                Base branch
              </label>
              <select
                id="compare-base"
                value={baseParam}
                onChange={(event) => setRefs(event.target.value, effectiveHead)}
                className="h-9 w-full rounded-md border border-line bg-surface px-3 font-mono text-[12px]"
              >
                {branches.map((branch) => (
                  <option key={branch.name} value={branch.name}>
                    {branch.name}
                  </option>
                ))}
              </select>
            </div>
            <div className="flex items-center justify-center pb-0.5">
              <Button
                type="button"
                variant="ghost"
                size="icon-sm"
                aria-label="Swap base and head branches"
                onClick={() => setRefs(effectiveHead, baseParam)}
                disabled={!effectiveHead}
              >
                <ArrowLeftRight className="size-4" />
              </Button>
            </div>
            <div className="space-y-1">
              <label
                htmlFor="compare-head"
                className="text-[11px] font-medium text-muted"
              >
                Compare branch
              </label>
              <select
                id="compare-head"
                value={effectiveHead}
                onChange={(event) => setRefs(baseParam, event.target.value)}
                className="h-9 w-full rounded-md border border-line bg-surface px-3 font-mono text-[12px]"
              >
                {branches.map((branch) => (
                  <option key={branch.name} value={branch.name}>
                    {branch.name}
                  </option>
                ))}
              </select>
            </div>
          </div>

          <div className="flex shrink-0 items-center gap-2">
            {compare.data?.existingMr ? (
              <Button asChild variant="secondary" size="sm">
                <Link
                  to={`${basePath}/merge_requests/${compare.data.existingMr.iid}`}
                >
                  <GitPullRequest className="size-4" />
                  View MR !{compare.data.existingMr.iid}
                </Link>
              </Button>
            ) : !sameRef &&
              context.canWriteGit &&
              (compare.data?.commits.length ?? 0) > 0 ? (
              <Button asChild variant="primary" size="sm">
                <Link
                  to={`${basePath}/merge_requests/new?source=${encodeURIComponent(effectiveHead)}&target=${encodeURIComponent(baseParam)}`}
                >
                  <GitPullRequest className="size-4" />
                  Create merge request
                </Link>
              </Button>
            ) : null}
          </div>
        </div>

        {!sameRef && compare.data ? (
          <div className="mt-3 flex flex-wrap items-center gap-2 border-t border-line pt-3 text-xs text-muted">
            <span className="inline-flex items-center gap-1.5 rounded-md border border-line bg-canvas px-2 py-0.5 font-mono text-[11px] text-ink">
              <GitBranch className="size-3 text-faint" />
              {compare.data.headRef}
              <ArrowRight className="size-3 text-faint" />
              {compare.data.baseRef}
            </span>
            <Badge tone="outline">
              {compare.data.commits.length} commit
              {compare.data.commits.length === 1 ? "" : "s"}
            </Badge>
            <Badge tone="outline">
              {compare.data.files.length} changed file
              {compare.data.files.length === 1 ? "" : "s"}
            </Badge>
          </div>
        ) : null}
      </div>

      {repo.isLoading ? (
        <div className="h-64 rounded-xl bg-elevated" />
      ) : branches.length < 2 ? (
        <EmptyState
          icon={GitBranch}
          title="Need at least two branches to compare"
          description="Create or push a second branch to inspect commit differences and file changesets."
          action={
            <Button asChild variant="secondary" size="sm">
              <Link to={`${basePath}/repository/branches`}>View branches</Link>
            </Button>
          }
        />
      ) : sameRef ? (
        <div className="rounded-xl border border-dashed border-line px-6 py-14 text-center">
          <FileDiff className="mx-auto size-6 text-faint" />
          <p className="mt-3 text-sm font-medium">Nothing to compare</p>
          <p className="mt-1 text-[13px] text-muted">
            Choose two different branches to view commits and changed files.
          </p>
        </div>
      ) : (
        <>
          <div className="flex gap-1 border-b border-line">
            {(
              [
                ["changes", "Changes", FileDiff, compare.data?.files.length],
                ["commits", "Commits", GitCommit, compare.data?.commits.length],
              ] as const
            ).map(([value, label, Icon, count]) => (
              <button
                key={value}
                type="button"
                onClick={() => setTab(value)}
                className={cn(
                  "relative flex h-10 items-center gap-1.5 px-3 text-[12px] font-medium text-muted transition-colors hover:text-ink",
                  tab === value &&
                    "text-ink after:absolute after:inset-x-2 after:bottom-0 after:h-0.5 after:rounded-full after:bg-accent"
                )}
              >
                <Icon className="size-3.5" />
                {label}
                {typeof count === "number" ? (
                  <span className="font-mono text-[10px] tabular-nums text-faint">
                    {count}
                  </span>
                ) : null}
              </button>
            ))}
          </div>

          {tab === "changes" ? (
            <DiffBrowser
              files={compare.data?.files ?? []}
              isLoading={compare.isLoading}
              error={compare.error}
              truncated={compare.data?.truncated}
              baseOutdated={compare.data?.baseOutdated}
              emptyTitle="No file differences"
              emptyDescription={`"${effectiveHead}" has no file changes compared to "${baseParam}".`}
              viewFileRef={compare.data?.headSha}
              projectBasePath={basePath}
              patchQueryKey={(file) => [
                "repository",
                groupSlug,
                projectSlug,
                "compare",
                baseParam,
                effectiveHead,
                "patch",
                file.path,
                file.oldPath,
              ]}
              fetchPatch={(file) =>
                api.get<MergeRequestPatchResponse>(
                  `${apiBase}/repository/compare/file${qs({
                    base: baseParam,
                    head: effectiveHead,
                    path: file.path,
                    oldPath:
                      file.oldPath && file.oldPath !== file.path
                        ? file.oldPath
                        : undefined,
                  })}`
                )
              }
            />
          ) : (
            <div className="overflow-hidden rounded-xl border border-line bg-surface shadow-card">
              {compare.isLoading ? (
                <div className="divide-y divide-line">
                  {[1, 2, 3].map((key) => (
                    <div key={key} className="h-16 bg-elevated/60" />
                  ))}
                </div>
              ) : (compare.data?.commits.length ?? 0) === 0 ? (
                <div className="px-5 py-16 text-center">
                  <GitCommit className="mx-auto size-6 text-faint" />
                  <p className="mt-3 text-sm font-medium">No commits ahead</p>
                  <p className="mt-1 text-[13px] text-muted">
                    "{effectiveHead}" has no commits ahead of "{baseParam}".
                  </p>
                </div>
              ) : (
                <div className="divide-y divide-line">
                  {compare.data?.commits.map((commit) => (
                    <div
                      key={commit.hash}
                      className="flex items-start gap-3 px-4 py-3.5"
                    >
                      <GitCommit className="mt-0.5 size-4 shrink-0 text-faint" />
                      <div className="min-w-0 flex-1">
                        <Link
                          to={`${basePath}/repository/commits/${commit.hash}`}
                          className="line-clamp-2 text-[13px] font-medium text-ink hover:text-accent"
                        >
                          {commit.message.split("\n")[0]}
                        </Link>
                        <p className="mt-0.5 text-[11px] text-faint">
                          {commit.author.name} ·{" "}
                          {relativeTime(commit.committedAt)}
                        </p>
                      </div>
                      <Link
                        to={`${basePath}/repository/commits/${commit.hash}`}
                        className="shrink-0 rounded-md border border-line px-2 py-1 font-mono text-[10px] text-muted hover:text-ink"
                      >
                        {commit.hash.slice(0, 8)}
                      </Link>
                    </div>
                  ))}
                </div>
              )}
            </div>
          )}
        </>
      )}
    </div>
  );
}
