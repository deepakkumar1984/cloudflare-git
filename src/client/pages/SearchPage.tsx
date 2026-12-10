import {
  ArrowUpRight,
  CheckCircle2,
  CircleDot,
  FolderGit2,
  GitPullRequest,
  Lock,
  Search,
  X,
} from "lucide-react";
import { useDeferredValue, useState } from "react";
import { Link, useSearchParams } from "react-router-dom";
import { EmptyState } from "@/components/EmptyState";
import { ErrorState, ListSkeleton } from "@/components/FeedbackState";
import { PageHeader } from "@/components/PageHeader";
import { Badge } from "@/components/ui/badge";
import { Input } from "@/components/ui/input";
import { useSearch } from "@/lib/queries";
import { cn, formatWorkState, relativeTime } from "@/lib/utils";

type ResultScope = "all" | "projects" | "issues" | "mergeRequests";

export function SearchPage() {
  const [params, setParams] = useSearchParams();
  const [scope, setScope] = useState<ResultScope>("all");
  const query = params.get("q") ?? "";
  const deferred = useDeferredValue(query);
  const results = useSearch(deferred);

  const projectCount = results.data?.projects.length ?? 0;
  const issueCount = results.data?.issues.length ?? 0;
  const mrCount = results.data?.mergeRequests.length ?? 0;
  const total = projectCount + issueCount + mrCount;

  const showProjects =
    (scope === "all" || scope === "projects") && projectCount > 0;
  const showIssues = (scope === "all" || scope === "issues") && issueCount > 0;
  const showMrs = (scope === "all" || scope === "mergeRequests") && mrCount > 0;

  return (
    <div className="space-y-6">
      <PageHeader
        title="Search"
        meta={
          query.trim().length >= 2 && !results.isLoading
            ? `${total} ${total === 1 ? "result" : "results"}`
            : undefined
        }
        description="Find projects, issues, and merge requests across your groups"
      />

      <div className="flex flex-col gap-3 lg:flex-row lg:items-center">
        <div className="relative min-w-0 flex-1">
          <Search
            className="pointer-events-none absolute left-3.5 top-1/2 size-4 -translate-y-1/2 text-faint"
            strokeWidth={1.5}
          />
          <Input
            autoFocus
            value={query}
            onChange={(event) => {
              const value = event.target.value;
              setParams(value ? { q: value } : {}, { replace: true });
            }}
            placeholder="Search projects, issues, and merge requests"
            className="pl-10 pr-11"
            aria-label="Search"
          />
          {query ? (
            <button
              type="button"
              onClick={() => setParams({}, { replace: true })}
              aria-label="Clear search"
              className="absolute right-0.5 top-1/2 flex size-10 -translate-y-1/2 items-center justify-center rounded-md text-faint hover:text-ink"
            >
              <X className="size-4" strokeWidth={1.5} />
            </button>
          ) : null}
        </div>

        {total > 0 ? (
          <div className="inline-flex shrink-0 overflow-x-auto rounded-xl border border-line bg-elevated p-1">
            {(
              [
                ["all", "All", total],
                ["projects", "Projects", projectCount],
                ["issues", "Issues", issueCount],
                ["mergeRequests", "Merge requests", mrCount],
              ] as const
            ).map(([value, label, count]) => (
              <button
                key={value}
                type="button"
                onClick={() => setScope(value)}
                className={cn(
                  "flex min-h-9 shrink-0 items-center gap-1.5 rounded-lg px-3 text-xs font-medium transition-colors",
                  scope === value
                    ? "bg-surface text-ink shadow-card"
                    : "text-muted hover:text-ink"
                )}
              >
                {label}
                <span className="font-mono text-xs tabular-nums text-faint">
                  {count}
                </span>
              </button>
            ))}
          </div>
        ) : null}
      </div>

      <div className="min-h-[320px]">
        {query.trim().length < 2 ? (
          <EmptyState
            icon={Search}
            className="min-h-[260px]"
            title="Type at least two characters"
            description="Matches project names, issue titles, and merge requests you have access to."
          />
        ) : results.isLoading ? (
          <ListSkeleton rows={4} />
        ) : results.error ? (
          <ErrorState
            title="Search failed"
            description="Try again in a moment."
            onRetry={() => void results.refetch()}
          />
        ) : total === 0 ? (
          <EmptyState
            icon={Search}
            className="min-h-[260px]"
            title={`No results for “${deferred.trim()}”`}
            description="Try a shorter term or a different spelling."
          />
        ) : (
          <div className="space-y-6">
            {showProjects ? (
              <section>
                <div className="mb-2.5 flex items-center gap-2">
                  <h2 className="text-sm font-medium text-ink">Projects</h2>
                  <span className="font-mono text-xs tabular-nums text-faint">
                    {projectCount}
                  </span>
                </div>
                <div className="overflow-hidden rounded-xl border border-line bg-surface shadow-card">
                  <div className="divide-y divide-line">
                    {results.data?.projects.map((project) => (
                      <Link
                        key={`${project.groupSlug}/${project.slug}`}
                        to={`/groups/${project.groupSlug}/${project.slug}`}
                        className="group flex min-h-14 items-start gap-3 px-5 py-3.5 transition-colors hover:bg-elevated/60"
                      >
                        <FolderGit2
                          className="mt-0.5 size-4 shrink-0 text-faint"
                          strokeWidth={1.5}
                        />
                        <div className="min-w-0 flex-1">
                          <div className="flex flex-wrap items-center gap-2">
                            <span className="text-sm font-medium text-ink group-hover:text-accent">
                              {project.name}
                            </span>
                            <span className="font-mono text-xs text-faint">
                              {project.groupSlug}/{project.slug}
                            </span>
                          </div>
                          {project.description ? (
                            <p className="mt-0.5 line-clamp-1 text-[13px] text-muted">
                              {project.description}
                            </p>
                          ) : null}
                          <p className="mt-1 text-xs tabular-nums text-faint">
                            {project.groupName} · updated{" "}
                            {relativeTime(project.updatedAt)}
                          </p>
                        </div>
                        <ArrowUpRight
                          className="mt-0.5 size-4 shrink-0 text-faint opacity-0 transition-opacity group-hover:opacity-100"
                          strokeWidth={1.5}
                        />
                      </Link>
                    ))}
                  </div>
                </div>
              </section>
            ) : null}

            {showIssues ? (
              <section>
                <div className="mb-2.5 flex items-center gap-2">
                  <h2 className="text-sm font-medium text-ink">Issues</h2>
                  <span className="font-mono text-xs tabular-nums text-faint">
                    {issueCount}
                  </span>
                </div>
                <div className="overflow-hidden rounded-xl border border-line bg-surface shadow-card">
                  <div className="divide-y divide-line">
                    {results.data?.issues.map((issue) => (
                      <Link
                        key={`${issue.groupSlug}/${issue.projectSlug}#${issue.iid}`}
                        to={`/groups/${issue.groupSlug}/${issue.projectSlug}/issues/${issue.iid}`}
                        className="group flex min-h-14 items-start gap-3 px-5 py-3.5 transition-colors hover:bg-elevated/60"
                      >
                        {issue.state === "opened" ? (
                          <CircleDot
                            className="mt-0.5 size-4 shrink-0 text-green"
                            strokeWidth={1.5}
                          />
                        ) : (
                          <CheckCircle2
                            className="mt-0.5 size-4 shrink-0 text-faint"
                            strokeWidth={1.5}
                          />
                        )}
                        <div className="min-w-0 flex-1">
                          <div className="flex flex-wrap items-center gap-2">
                            <span className="text-sm font-medium text-ink group-hover:text-accent">
                              {issue.title}
                            </span>
                            {issue.confidential ? (
                              <Badge tone="red">
                                <Lock className="size-3" strokeWidth={1.5} />
                                Confidential
                              </Badge>
                            ) : null}
                          </div>
                          <p className="mt-1 text-xs tabular-nums text-faint">
                            <span className="font-mono">
                              {issue.groupSlug}/{issue.projectSlug}#{issue.iid}
                            </span>{" "}
                            · {formatWorkState(issue.state)} · updated{" "}
                            {relativeTime(issue.updatedAt)}
                          </p>
                        </div>
                        <ArrowUpRight
                          className="mt-0.5 size-4 shrink-0 text-faint opacity-0 transition-opacity group-hover:opacity-100"
                          strokeWidth={1.5}
                        />
                      </Link>
                    ))}
                  </div>
                </div>
              </section>
            ) : null}

            {showMrs ? (
              <section>
                <div className="mb-2.5 flex items-center gap-2">
                  <h2 className="text-sm font-medium text-ink">
                    Merge requests
                  </h2>
                  <span className="font-mono text-xs tabular-nums text-faint">
                    {mrCount}
                  </span>
                </div>
                <div className="overflow-hidden rounded-xl border border-line bg-surface shadow-card">
                  <div className="divide-y divide-line">
                    {results.data?.mergeRequests.map((mr) => (
                      <Link
                        key={`${mr.groupSlug}/${mr.projectSlug}!${mr.iid}`}
                        to={`/groups/${mr.groupSlug}/${mr.projectSlug}/merge_requests/${mr.iid}`}
                        className="group flex min-h-14 items-start gap-3 px-5 py-3.5 transition-colors hover:bg-elevated/60"
                      >
                        <GitPullRequest
                          className="mt-0.5 size-4 shrink-0 text-green"
                          strokeWidth={1.5}
                        />
                        <div className="min-w-0 flex-1">
                          <div className="flex flex-wrap items-center gap-2">
                            <span className="text-sm font-medium text-ink group-hover:text-accent">
                              {mr.title}
                            </span>
                            <Badge
                              tone={
                                mr.state === "opened"
                                  ? "green"
                                  : mr.state === "merged"
                                    ? "accent"
                                    : "red"
                              }
                            >
                              {formatWorkState(mr.state)}
                            </Badge>
                          </div>
                          <p className="mt-1 text-xs tabular-nums text-faint">
                            <span className="font-mono">
                              {mr.groupSlug}/{mr.projectSlug}!{mr.iid}
                            </span>{" "}
                            ·{" "}
                            <span className="font-mono">{mr.sourceBranch}</span>{" "}
                            →{" "}
                            <span className="font-mono">{mr.targetBranch}</span>{" "}
                            · updated {relativeTime(mr.updatedAt)}
                          </p>
                        </div>
                        <ArrowUpRight
                          className="mt-0.5 size-4 shrink-0 text-faint opacity-0 transition-opacity group-hover:opacity-100"
                          strokeWidth={1.5}
                        />
                      </Link>
                    ))}
                  </div>
                </div>
              </section>
            ) : null}
          </div>
        )}
      </div>
    </div>
  );
}
