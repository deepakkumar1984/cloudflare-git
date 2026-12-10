import { ArrowLeft, Folder, GitCommitHorizontal, GitMerge } from "lucide-react";
import { Link, useParams } from "react-router-dom";
import { DiffBrowser } from "@/components/DiffBrowser";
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
    <div className="space-y-4">
      <div className="flex flex-wrap items-center justify-between gap-2">
        <Link
          to={`${base}/repository/commits`}
          className="inline-flex items-center gap-1.5 text-[12px] font-medium text-muted hover:text-ink"
        >
          <ArrowLeft className="size-3.5" />
          Commit history
        </Link>
        {commit.data ? (
          <Button asChild variant="secondary" size="sm">
            <Link
              to={`${base}/repository?ref=${encodeURIComponent(commit.data.commit.hash)}`}
            >
              <Folder className="size-3.5" />
              Browse files
            </Link>
          </Button>
        ) : null}
      </div>

      {commit.isLoading ? (
        <div className="h-72 rounded-xl bg-elevated" />
      ) : commit.error || !commit.data ? (
        <div className="rounded-xl border border-dashed border-line px-6 py-16 text-center">
          <p className="text-sm font-semibold">Commit not found</p>
        </div>
      ) : (
        <>
          <header className="rounded-xl border border-line bg-surface p-5 shadow-card">
            <div className="flex items-start gap-3">
              <span className="flex size-10 shrink-0 items-center justify-center rounded-xl border border-line bg-canvas text-muted">
                {commit.data.commit.parents.length > 1 ? (
                  <GitMerge className="size-4" />
                ) : (
                  <GitCommitHorizontal className="size-4" />
                )}
              </span>
              <div className="min-w-0">
                <p className="whitespace-pre-wrap text-[15px] font-semibold leading-6 text-ink">
                  {commit.data.commit.message}
                </p>
                <p className="mt-2 text-[12px] text-muted">
                  <span className="font-medium text-ink">
                    {commit.data.commit.author.name}
                  </span>{" "}
                  &lt;{commit.data.commit.author.email}&gt; committed{" "}
                  {dateTime(commit.data.commit.committedAt)}
                </p>
              </div>
            </div>
            <div className="mt-4 flex flex-wrap items-center gap-2 border-t border-line pt-3">
              <Badge tone="outline">
                <span className="font-mono">{commit.data.commit.hash}</span>
              </Badge>
              <span className="text-[11px] text-faint">
                {context.project.name}
              </span>
            </div>
          </header>

          <div className="grid gap-4 sm:grid-cols-2">
            <div className="rounded-xl border border-line bg-surface p-4 shadow-card">
              <p className="mono-label">Parents</p>
              {commit.data.commit.parents.length === 0 ? (
                <p className="mt-2 text-[12px] text-muted">Root commit</p>
              ) : (
                <div className="mt-2 space-y-2">
                  {commit.data.commit.parents.map((parent) => (
                    <Link
                      key={parent}
                      to={`${base}/repository/commits/${parent}`}
                      className="block truncate font-mono text-[11px] text-accent hover:underline"
                    >
                      {parent}
                    </Link>
                  ))}
                </div>
              )}
            </div>
            <div className="rounded-xl border border-line bg-surface p-4 shadow-card">
              <p className="mono-label">Committer</p>
              <p className="mt-2 text-[12px] text-ink">
                {commit.data.commit.committer.name}
              </p>
              <p className="font-mono text-[10px] text-faint">
                {commit.data.commit.committer.email}
              </p>
              <p className="mt-2 text-[10px] text-faint">
                Authored {dateTime(commit.data.commit.authoredAt)}
              </p>
            </div>
          </div>

          <section className="space-y-3">
            <div className="flex items-center justify-between">
              <h2 className="text-sm font-semibold text-ink">Changeset</h2>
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
