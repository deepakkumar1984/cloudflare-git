import {
  CheckCircle2,
  CircleDot,
  GitPullRequest,
  MessageSquare,
  Plus,
  Search,
  Users,
  X,
  XCircle,
} from "lucide-react";
import { useDeferredValue, useState } from "react";
import { Link, useParams } from "react-router-dom";
import { EmptyState } from "@/components/EmptyState";
import { ErrorState, ListSkeleton } from "@/components/FeedbackState";
import { PageHeader } from "@/components/PageHeader";
import { Avatar } from "@/components/ui/avatar";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { useMe, useMergeRequests } from "@/lib/queries";
import type { MergeRequestSummary } from "@/lib/types";
import { cn, formatWorkState, relativeTime } from "@/lib/utils";
import { useProjectContext } from "./ProjectLayout";

const stateOptions = [
  { value: "opened", label: "Open", icon: CircleDot },
  { value: "merged", label: "Merged", icon: GitPullRequest },
  { value: "closed", label: "Closed", icon: XCircle },
  { value: "all", label: "All", icon: GitPullRequest },
] as const;

function StateIcon({ state }: { state: MergeRequestSummary["state"] }) {
  if (state === "merged") {
    return (
      <GitPullRequest
        className="mt-0.5 size-4 shrink-0 text-accent"
        strokeWidth={1.5}
      />
    );
  }
  if (state === "closed") {
    return (
      <XCircle className="mt-0.5 size-4 shrink-0 text-red" strokeWidth={1.5} />
    );
  }
  return (
    <CircleDot
      className="mt-0.5 size-4 shrink-0 text-green"
      strokeWidth={1.5}
    />
  );
}

export function MergeRequestsPage() {
  const { groupSlug = "", projectSlug = "" } = useParams();
  const context = useProjectContext();
  const me = useMe();
  const [state, setState] = useState("opened");
  const [query, setQuery] = useState("");
  const [reviewer, setReviewer] = useState("");
  const deferredQuery = useDeferredValue(query);
  const base = `/groups/${groupSlug}/${projectSlug}`;
  const mergeRequests = useMergeRequests(groupSlug, projectSlug, {
    state,
    q: deferredQuery || undefined,
    reviewer: reviewer || undefined,
    perPage: 40,
  });

  const total = mergeRequests.data?.total ?? 0;
  const hasFilters = Boolean(query.trim() || reviewer);

  return (
    <div className="space-y-5">
      <PageHeader
        title="Merge requests"
        meta={`${total} ${state === "all" ? "total" : formatWorkState(state).toLowerCase()}`}
        actions={
          context.canWriteGit ? (
            <Button asChild variant="primary">
              <Link to={`${base}/merge_requests/new`}>
                <Plus className="size-4" strokeWidth={1.5} />
                New merge request
              </Link>
            </Button>
          ) : null
        }
      />

      <div className="flex flex-col gap-3 lg:flex-row lg:items-center">
        <div className="inline-flex shrink-0 overflow-x-auto rounded-xl border border-line bg-elevated p-1">
          {stateOptions.map((option) => (
            <button
              key={option.value}
              type="button"
              onClick={() => setState(option.value)}
              className={cn(
                "flex min-h-9 shrink-0 items-center gap-1.5 rounded-lg px-3 text-[13px] font-medium transition-colors",
                state === option.value
                  ? "bg-surface text-ink shadow-card"
                  : "text-muted hover:text-ink"
              )}
            >
              <option.icon className="size-4" strokeWidth={1.5} />
              {option.label}
            </button>
          ))}
        </div>

        <div className="relative min-w-0 flex-1">
          <Search
            className="pointer-events-none absolute left-3.5 top-1/2 size-4 -translate-y-1/2 text-faint"
            strokeWidth={1.5}
          />
          <Input
            value={query}
            onChange={(event) => setQuery(event.target.value)}
            placeholder="Search merge requests"
            className="pl-10 pr-11"
            aria-label="Search merge requests"
          />
          {query ? (
            <button
              type="button"
              onClick={() => setQuery("")}
              aria-label="Clear search"
              className="absolute right-0.5 top-1/2 flex size-10 -translate-y-1/2 items-center justify-center rounded-md text-faint hover:text-ink"
            >
              <X className="size-4" strokeWidth={1.5} />
            </button>
          ) : null}
        </div>

        <button
          type="button"
          onClick={() => {
            if (!me.data) return;
            setReviewer((current) =>
              current === me.data.user.id ? "" : me.data.user.id
            );
          }}
          className={cn(
            "flex h-11 shrink-0 items-center justify-center gap-2 rounded-lg border px-4 text-[13px] font-medium transition-colors",
            reviewer
              ? "border-accent/30 bg-accent-soft text-accent-strong"
              : "border-line bg-surface text-muted hover:border-line-strong hover:text-ink"
          )}
        >
          <Users className="size-4" strokeWidth={1.5} />
          Requested for me
        </button>
      </div>

      {mergeRequests.isLoading ? (
        <ListSkeleton rows={4} />
      ) : mergeRequests.error ? (
        <ErrorState
          title="Could not load merge requests"
          onRetry={() => void mergeRequests.refetch()}
        />
      ) : (mergeRequests.data?.mergeRequests.length ?? 0) === 0 ? (
        <EmptyState
          icon={GitPullRequest}
          title={
            hasFilters ? "No matching merge requests" : "No merge requests yet"
          }
          description={
            hasFilters
              ? "Clear filters to see all merge requests in this project."
              : "Push a branch and open a merge request to start a code review."
          }
          action={
            hasFilters ? (
              <Button
                type="button"
                variant="secondary"
                onClick={() => {
                  setQuery("");
                  setReviewer("");
                }}
              >
                Clear filters
              </Button>
            ) : context.canWriteGit ? (
              <Button asChild variant="primary">
                <Link to={`${base}/merge_requests/new`}>
                  <Plus className="size-4" strokeWidth={1.5} />
                  New merge request
                </Link>
              </Button>
            ) : null
          }
        />
      ) : (
        <div className="overflow-hidden rounded-xl border border-line bg-surface shadow-card">
          <div className="divide-y divide-line">
            {mergeRequests.data?.mergeRequests.map((mr) => (
              <div
                key={mr.id}
                className="flex items-start gap-3.5 px-5 py-3.5 transition-colors hover:bg-elevated/50"
              >
                <StateIcon state={mr.state} />
                <div className="min-w-0 flex-1">
                  <div className="flex flex-wrap items-center gap-2">
                    <Link
                      to={`${base}/merge_requests/${mr.iid}`}
                      className="text-sm font-medium text-ink hover:text-accent"
                    >
                      {mr.title}
                    </Link>
                    {mr.draft ? <Badge tone="neutral">Draft</Badge> : null}
                    {mr.mergeDetection === "manual" ? (
                      <Badge tone="accent">Manually merged</Badge>
                    ) : null}
                    {mr.mergeDetection === "heuristic" ? (
                      <Badge tone="accent">Auto-detected merge</Badge>
                    ) : null}
                  </div>
                  <div className="mt-1 flex flex-wrap items-center gap-2 text-xs text-faint">
                    <span className="font-mono tabular-nums">!{mr.iid}</span>
                    <span>·</span>
                    <span className="font-mono">
                      {mr.sourceBranch} → {mr.targetBranch}
                    </span>
                    <span>·</span>
                    <span>
                      opened {relativeTime(mr.createdAt)} by {mr.author.name}
                    </span>
                  </div>
                </div>
                <div className="flex shrink-0 items-center gap-3">
                  <span className="hidden items-center gap-1 font-mono text-xs tabular-nums text-faint sm:flex">
                    <MessageSquare className="size-4" strokeWidth={1.5} />
                    {mr.reviewers.length}
                  </span>
                  <span className="hidden items-center gap-1 font-mono text-xs tabular-nums text-faint sm:flex">
                    <CheckCircle2
                      className="size-4 text-green"
                      strokeWidth={1.5}
                    />
                    {mr.approvalCount}
                  </span>
                  <div className="flex -space-x-1.5">
                    {mr.reviewers.slice(0, 3).map((person) => (
                      <Avatar
                        key={person.id}
                        name={person.name}
                        src={person.image}
                        className="size-7 border-2 border-surface"
                      />
                    ))}
                  </div>
                </div>
              </div>
            ))}
          </div>
        </div>
      )}
    </div>
  );
}
