import { ArrowLeft, Folder, GitCommitHorizontal, GitMerge } from "lucide-react";
import { Link, useParams } from "react-router-dom";
import { DiffBrowser } from "@/components/DiffBrowser";
import { ErrorState } from "@/components/FeedbackState";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { api, qs } from "@/lib/api";
import { useRepositoryCommit, useRepositoryCommitDiff } from "@/lib/queries";
import type { MergeRequestPatchResponse } from "@/lib/types";
import { dateTime } from "@/lib/utils";
import { useProjectContext } from "./ProjectLayout";

export function RepositoryCommitPage() {
  const { groupSlug = "", projectSlug = "", sha = "" } = useParams();
  const context = useProjectContext();
  const base = `/groups/${groupSlug}/${projectSlug}`;
  const apiBase = `/groups/${groupSlug}/projects/${projectSlug}`;
  const commit = useRepositoryCommit(groupSlug, projectSlug, sha);
  const diff = useRepositoryCommitDiff(
    groupSlug,
    projectSlug,
    sha,
    Boolean(commit.data)
  );

  return (
    <div className="space-y-5">
      <div className="flex flex-wrap items-center justify-between gap-3">
        <Link
          to={`${base}/repository/commits`}
          className="inline-flex min-h-11 items-center gap-1.5 text-sm font-medium text-muted hover:text-ink"
        >
          <ArrowLeft className="size-4" strokeWidth={1.5} />
          Commit history
        </Link>
        {commit.data ? (
          <Button asChild variant="secondary">
            <Link
              to={`${base}/repository?ref=${encodeURIComponent(commit.data.commit.hash)}`}
            >
              <Folder className="size-4" strokeWidth={1.5} />
              Browse files at commit
            </Link>
          </Button>
        ) : null}
      </div>

      {commit.isLoading ? (
        <div className="h-72 rounded-xl bg-elevated" />
      ) : commit.error || !commit.data ? (
        <ErrorState
          title="Commit not found"
          description="This commit hash may not exist in this repository."
          onRetry={() => void commit.refetch()}
        />
      ) : (
        <>
          <header className="rounded-xl border border-line bg-surface p-6 shadow-card">
            <div className="flex items-start gap-3.5">
              <span className="flex size-10 shrink-0 items-center justify-center rounded-xl border border-line bg-canvas text-muted">
                {commit.data.commit.parents.length > 1 ? (
                  <GitMerge className="size-4" strokeWidth={1.5} />
                ) : (
                  <GitCommitHorizontal className="size-4" strokeWidth={1.5} />
                )}
              </span>
              <div className="min-w-0 flex-1">
                <p className="whitespace-pre-wrap text-base font-medium leading-6 text-ink">
                  {commit.data.commit.message}
                </p>
                <p className="mt-1.5 text-[13px] text-muted">
                  <span className="font-medium text-ink">
                    {commit.data.commit.author.name}
                  </span>{" "}
                  committed {dateTime(commit.data.commit.committedAt)}
                </p>
              </div>
            </div>

            <dl className="mt-5 grid gap-4 border-t border-line pt-4 text-xs sm:grid-cols-3">
              <div>
                <dt className="text-faint">Commit</dt>
                <dd className="mt-1">
                  <Badge tone="outline">
                    <span className="font-mono">
                      {commit.data.commit.hash.slice(0, 12)}
                    </span>
                  </Badge>
                </dd>
              </div>
              <div>
                <dt className="text-faint">Parents</dt>
                <dd className="mt-1 flex flex-wrap gap-1.5 font-mono">
                  {commit.data.commit.parents.length === 0 ? (
                    <span className="text-muted">Root commit</span>
                  ) : (
                    commit.data.commit.parents.map((parent) => (
                      <Link
                        key={parent}
                        to={`${base}/repository/commits/${parent}`}
                        className="text-accent hover:underline"
                      >
                        {parent.slice(0, 10)}
                      </Link>
                    ))
                  )}
                </dd>
              </div>
              <div>
                <dt className="text-faint">Project</dt>
                <dd className="mt-1 text-ink">{context.project.name}</dd>
              </div>
            </dl>
          </header>

          <section className="space-y-3">
            <div className="flex items-center justify-between">
              <h2 className="text-[15px] font-medium text-ink">Changes</h2>
              {diff.data ? (
                <span className="font-mono text-xs tabular-nums text-faint">
                  {diff.data.files.length} file
                  {diff.data.files.length === 1 ? "" : "s"}
                </span>
              ) : null}
            </div>
            <DiffBrowser
              files={diff.data?.files ?? []}
              isLoading={diff.isLoading}
              error={diff.error}
              truncated={diff.data?.truncated}
              emptyTitle="No changed files"
              emptyDescription="This commit has no file changes compared to its parent."
              viewFileRef={commit.data.commit.hash}
              projectBasePath={base}
              patchQueryKey={(file) => [
                "repository",
                groupSlug,
                projectSlug,
                "commit",
                sha,
                "patch",
                file.path,
                file.oldPath,
              ]}
              fetchPatch={(file) =>
                api.get<MergeRequestPatchResponse>(
                  `${apiBase}/repository/commits/${sha}/diff/file${qs({
                    path: file.path,
                    oldPath:
                      file.oldPath && file.oldPath !== file.path
                        ? file.oldPath
                        : undefined,
                  })}`
                )
              }
            />
          </section>
        </>
      )}
    </div>
  );
}
