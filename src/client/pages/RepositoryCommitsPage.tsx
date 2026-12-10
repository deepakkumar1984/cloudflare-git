import { ChevronLeft, ChevronRight, GitBranch } from "lucide-react";
import { useState } from "react";
import { Link, useParams, useSearchParams } from "react-router-dom";
import { ErrorState, ListSkeleton } from "@/components/FeedbackState";
import { RepositorySubNav } from "@/components/RepositorySubNav";
import { Button } from "@/components/ui/button";
import { Select } from "@/components/ui/select";
import { useRepository, useRepositoryCommits } from "@/lib/queries";
import type { RepositoryCommit } from "@/lib/types";
import { dateTime, relativeTime } from "@/lib/utils";
import { useProjectContext } from "./ProjectLayout";

function CommitRow({
  commit,
  groupSlug,
  projectSlug,
  first,
}: {
  commit: RepositoryCommit;
  groupSlug: string;
  projectSlug: string;
  first: boolean;
}) {
  return (
    <div className="flex items-center gap-3.5 px-5 py-3.5 transition-colors hover:bg-elevated/40">
      <div className="flex w-4 shrink-0 justify-center">
        <span
          className={
            first
              ? "size-2.5 rounded-full bg-accent"
              : "size-2 rounded-full bg-line-strong"
          }
        />
      </div>
      <div className="min-w-0 flex-1">
        <Link
          to={`/groups/${groupSlug}/${projectSlug}/repository/commits/${commit.hash}`}
          className="line-clamp-1 text-sm font-medium text-ink hover:text-accent"
        >
          {commit.message.split("\n")[0]}
        </Link>
        <p className="mt-0.5 text-xs text-faint">
          {commit.author.name} · {relativeTime(commit.committedAt)}
        </p>
      </div>
      <Link
        to={`/groups/${groupSlug}/${projectSlug}/repository/commits/${commit.hash}`}
        className="hidden min-h-9 shrink-0 items-center rounded-md border border-line bg-canvas px-2.5 font-mono text-xs tabular-nums text-muted hover:text-ink sm:inline-flex"
      >
        {commit.hash.slice(0, 8)}
      </Link>
    </div>
  );
}

export function RepositoryCommitsPage() {
  const { groupSlug = "", projectSlug = "" } = useParams();
  const context = useProjectContext();
  const [searchParams, setSearchParams] = useSearchParams();
  const [offset, setOffset] = useState(0);
  const summary = useRepository(groupSlug, projectSlug);
  const ref =
    searchParams.get("ref") ||
    summary.data?.defaultBranch ||
    context.project.defaultBranch;
  const commits = useRepositoryCommits(groupSlug, projectSlug, ref, offset);

  return (
    <div className="space-y-5">
      <div className="flex flex-wrap items-center justify-between gap-3">
        <RepositorySubNav
          groupSlug={groupSlug}
          projectSlug={projectSlug}
          branchCount={summary.data?.branches.length}
          currentRef={ref}
        />

        <div className="flex items-center gap-2.5">
          <GitBranch className="size-4 text-faint" strokeWidth={1.5} />
          <Select
            value={ref}
            onChange={(event) => {
              setOffset(0);
              setSearchParams({ ref: event.target.value });
            }}
            wrapperClassName="w-48"
            className="font-mono text-xs"
            aria-label="Branch"
          >
            {(summary.data?.branches ?? []).map((branch) => (
              <option key={branch.name} value={branch.name}>
                {branch.name}
              </option>
            ))}
          </Select>
        </div>
      </div>

      {commits.isLoading ? (
        <ListSkeleton rows={5} />
      ) : commits.error ? (
        <ErrorState
          title="Could not load commits"
          onRetry={() => void commits.refetch()}
        />
      ) : (
        <div className="overflow-hidden rounded-xl border border-line bg-surface shadow-card">
          {commits.data?.commits.length === 0 ? (
            <p className="px-6 py-14 text-center text-sm text-muted">
              No commits on this branch yet
            </p>
          ) : (
            <div className="divide-y divide-line">
              {commits.data?.commits.map((commit, index) => (
                <CommitRow
                  key={commit.hash}
                  commit={commit}
                  groupSlug={groupSlug}
                  projectSlug={projectSlug}
                  first={index === 0 && offset === 0}
                />
              ))}
            </div>
          )}

          <div className="flex items-center justify-between border-t border-line bg-canvas/50 px-5 py-2.5">
            <span className="text-xs text-faint">
              {commits.data?.commits[0]
                ? `Head ${commits.data.commits[0].hash.slice(0, 8)} · ${dateTime(commits.data.commits[0].committedAt)}`
                : offset > 0
                  ? `Showing from #${offset + 1}`
                  : "Newest first"}
            </span>
            <div className="flex items-center gap-1">
              <Button
                variant="ghost"
                size="icon"
                onClick={() => setOffset(Math.max(0, offset - 30))}
                disabled={offset === 0}
                aria-label="Newer commits"
              >
                <ChevronLeft className="size-4" strokeWidth={1.5} />
              </Button>
              <Button
                variant="ghost"
                size="icon"
                onClick={() => setOffset(offset + 30)}
                disabled={!commits.data?.hasMore}
                aria-label="Older commits"
              >
                <ChevronRight className="size-4" strokeWidth={1.5} />
              </Button>
            </div>
          </div>
        </div>
      )}
    </div>
  );
}
