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
import { useDeferredValue } from "react";
import { Link, useSearchParams } from "react-router-dom";
import { Badge } from "@/components/ui/badge";
import { Input } from "@/components/ui/input";
import { useSearch } from "@/lib/queries";
import { relativeTime } from "@/lib/utils";

export function SearchPage() {
  const [params, setParams] = useSearchParams();
  const query = params.get("q") ?? "";
  const deferred = useDeferredValue(query);
  const results = useSearch(deferred);
  const total =
    (results.data?.projects.length ?? 0) +
    (results.data?.issues.length ?? 0) +
    (results.data?.mergeRequests.length ?? 0);

  return (
    <div className="space-y-5">
      <div className="flex items-baseline gap-2.5">
        <h1 className="text-xl font-medium tracking-[-0.015em] text-ink">
          Search
        </h1>
        {query.trim().length >= 2 && !results.isLoading ? (
          <span className="font-mono text-xs tabular-nums text-faint">
            {total} {total === 1 ? "result" : "results"}
          </span>
        ) : null}
      </div>

      <div className="relative">
        <Search
          className="pointer-events-none absolute left-3 top-1/2 size-4 -translate-y-1/2 text-faint"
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
          className="h-10 pl-9 pr-9"
          aria-label="Search"
        />
        {query ? (
          <button
            type="button"
            onClick={() => setParams({}, { replace: true })}
            aria-label="Clear search"
            className="absolute right-3 top-1/2 -translate-y-1/2 rounded p-0.5 text-faint hover:text-ink"
          >
            <X className="size-4" strokeWidth={1.5} />
          </button>
        ) : null}
      </div>

      <div className="min-h-[320px]">
        {query.trim().length < 2 ? (
          <div className="flex min-h-[260px] flex-col items-center justify-center rounded-xl border border-dashed border-line px-6 text-center">
            <Search className="size-5 text-faint" strokeWidth={1.5} />
            <p className="mt-3 text-sm font-medium text-ink">
              Type at least two characters
            </p>
            <p className="mt-1 text-[13px] text-muted">
              Matches project names, issues, and merge requests
            </p>
          </div>
        ) : results.isLoading ? (
          <div className="space-y-3">
            {[1, 2, 3].map((key) => (
              <div key={key} className="h-20 rounded-xl bg-elevated" />
            ))}
          </div>
        ) : results.error ? (
          <div className="flex min-h-[260px] flex-col items-center justify-center rounded-xl border border-dashed border-line px-6 text-center">
            <p className="text-sm font-medium text-ink">Search failed</p>
            <p className="mt-1 text-[13px] text-muted">Try again in a moment</p>
          </div>
        ) : total === 0 ? (
          <div className="flex min-h-[260px] flex-col items-center justify-center rounded-xl border border-dashed border-line px-6 text-center">
            <Search className="size-5 text-faint" strokeWidth={1.5} />
            <p className="mt-3 text-sm font-medium text-ink">
              No results for “{deferred.trim()}”
            </p>
            <p className="mt-1 text-[13px] text-muted">
              Try a shorter term or a different spelling
            </p>
          </div>
        ) : (
          <div className="space-y-6">
            {(results.data?.projects.length ?? 0) > 0 ? (
              <section>
                <div className="mb-2.5 flex items-center gap-2">
                  <h2 className="text-sm font-medium text-ink">Projects</h2>
                  <span className="font-mono text-xs tabular-nums text-faint">
                    {results.data?.projects.length}
                  </span>
                </div>
                <div className="overflow-hidden rounded-xl border border-line bg-surface shadow-card">
                  <div className="divide-y divide-line">
                    {results.data?.projects.map((project) => (
                      <Link
                        key={`${project.groupSlug}/${project.slug}`}
                        to={`/groups/${project.groupSlug}/${project.slug}`}
                        className="group flex items-start gap-3 px-4 py-3 transition-colors hover:bg-elevated/60"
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
                            <p className="mt-0.5 line-clamp-1 text-xs text-muted">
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

            {(results.data?.issues.length ?? 0) > 0 ? (
              <section>
                <div className="mb-2.5 flex items-center gap-2">
                  <h2 className="text-sm font-medium text-ink">Issues</h2>
                  <span className="font-mono text-xs tabular-nums text-faint">
                    {results.data?.issues.length}
                  </span>
                </div>
                <div className="overflow-hidden rounded-xl border border-line bg-surface shadow-card">
                  <div className="divide-y divide-line">
                    {results.data?.issues.map((issue) => (
                      <Link
                        key={`${issue.groupSlug}/${issue.projectSlug}#${issue.iid}`}
                        to={`/groups/${issue.groupSlug}/${issue.projectSlug}/issues/${issue.iid}`}
                        className="group flex items-start gap-3 px-4 py-3 transition-colors hover:bg-elevated/60"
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
                            · {issue.state} · updated{" "}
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

            {(results.data?.mergeRequests.length ?? 0) > 0 ? (
              <section>
                <div className="mb-2.5 flex items-center gap-2">
                  <h2 className="text-sm font-medium text-ink">
                    Merge requests
                  </h2>
                  <span className="font-mono text-xs tabular-nums text-faint">
                    {results.data?.mergeRequests.length}
                  </span>
                </div>
                <div className="overflow-hidden rounded-xl border border-line bg-surface shadow-card">
                  <div className="divide-y divide-line">
                    {results.data?.mergeRequests.map((mr) => (
                      <Link
                        key={`${mr.groupSlug}/${mr.projectSlug}!${mr.iid}`}
                        to={`/groups/${mr.groupSlug}/${mr.projectSlug}/merge_requests/${mr.iid}`}
                        className="group flex items-start gap-3 px-4 py-3 transition-colors hover:bg-elevated/60"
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
                              {mr.state}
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
