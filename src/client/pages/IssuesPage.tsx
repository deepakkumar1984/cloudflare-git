import {
  CheckCircle2,
  ChevronLeft,
  ChevronRight,
  CircleDot,
  ListChecks,
  Plus,
  Search,
  X,
} from "lucide-react";
import { useDeferredValue, useState } from "react";
import { Link, useParams } from "react-router-dom";
import { Avatar } from "@/components/ui/avatar";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import {
  useIssues,
  useLabels,
  useMilestones,
  useProjectMembers,
} from "@/lib/queries";
import { canCreateIssue } from "@shared/permissions";
import { cn, relativeTime } from "@/lib/utils";
import { useProjectContext } from "./ProjectLayout";

function StateTabs({
  state,
  onChange,
}: {
  state: string;
  onChange: (value: string) => void;
}) {
  const options = [
    { value: "opened", label: "Open", icon: CircleDot },
    { value: "closed", label: "Closed", icon: CheckCircle2 },
    { value: "all", label: "All", icon: ListChecks },
  ];
  return (
    <div className="inline-flex rounded-lg border border-line bg-elevated p-0.5">
      {options.map((option) => (
        <button
          key={option.value}
          type="button"
          onClick={() => onChange(option.value)}
          className={cn(
            "flex h-8 items-center gap-1.5 rounded-md px-3 text-[13px] font-medium transition-colors",
            state === option.value
              ? "bg-surface text-ink shadow-card"
              : "text-muted hover:text-ink"
          )}
        >
          <option.icon className="size-3.5" strokeWidth={1.5} />
          {option.label}
        </button>
      ))}
    </div>
  );
}

export function IssuesPage() {
  const { groupSlug = "", projectSlug = "" } = useParams();
  const context = useProjectContext();
  const [state, setState] = useState("opened");
  const [query, setQuery] = useState("");
  const [label, setLabel] = useState("");
  const [assignee, setAssignee] = useState("");
  const [milestone, setMilestone] = useState("");
  const [page, setPage] = useState(1);
  const deferredQuery = useDeferredValue(query);
  const base = `/groups/${groupSlug}/${projectSlug}`;

  const issues = useIssues(groupSlug, projectSlug, {
    state,
    q: deferredQuery || undefined,
    label: label || undefined,
    assignee: assignee || undefined,
    milestone: milestone || undefined,
    page,
    perPage: 25,
  });
  const labels = useLabels(groupSlug, projectSlug);
  const milestones = useMilestones(groupSlug, projectSlug);
  const members = useProjectMembers(groupSlug, projectSlug);

  const total = issues.data?.total ?? 0;
  const perPage = issues.data?.perPage ?? 25;
  const pages = Math.max(1, Math.ceil(total / perPage));
  const canCreate = canCreateIssue(context.project.role);

  function resetPage() {
    setPage(1);
  }

  const hasFilters = Boolean(query.trim() || label || assignee || milestone);

  function clearFilters() {
    setQuery("");
    setLabel("");
    setAssignee("");
    setMilestone("");
    setPage(1);
  }

  return (
    <div className="space-y-4">
      <header className="flex flex-wrap items-center justify-between gap-3">
        <div className="flex items-baseline gap-2.5">
          <h1 className="text-lg font-medium text-ink">Issues</h1>
          <span className="font-mono text-xs tabular-nums text-faint">
            {total} {state === "all" ? "total" : state}
          </span>
        </div>
        <div className="flex flex-wrap items-center gap-2">
          <Button asChild variant="ghost" size="sm">
            <Link to={`${base}/labels`}>Labels</Link>
          </Button>
          <Button asChild variant="ghost" size="sm">
            <Link to={`${base}/milestones`}>Milestones</Link>
          </Button>
          {canCreate ? (
            <Button asChild variant="primary" size="sm">
              <Link to={`${base}/issues/new`}>
                <Plus className="size-4" strokeWidth={1.5} />
                New issue
              </Link>
            </Button>
          ) : null}
        </div>
      </header>

      <div className="flex flex-col gap-3 lg:flex-row lg:items-center">
        <StateTabs
          state={state}
          onChange={(value) => {
            setState(value);
            resetPage();
          }}
        />
        <div className="relative min-w-0 flex-1">
          <Search
            className="pointer-events-none absolute left-3 top-1/2 size-4 -translate-y-1/2 text-faint"
            strokeWidth={1.5}
          />
          <Input
            value={query}
            onChange={(event) => {
              setQuery(event.target.value);
              resetPage();
            }}
            placeholder="Search issues"
            className="pl-9 pr-8"
            aria-label="Search issues"
          />
          {query ? (
            <button
              type="button"
              onClick={() => {
                setQuery("");
                resetPage();
              }}
              aria-label="Clear search"
              className="absolute right-2.5 top-1/2 -translate-y-1/2 rounded p-0.5 text-faint hover:text-ink"
            >
              <X className="size-3.5" strokeWidth={1.5} />
            </button>
          ) : null}
        </div>
        <div className="flex flex-wrap gap-2">
          <select
            value={label}
            onChange={(event) => {
              setLabel(event.target.value);
              resetPage();
            }}
            className="h-9 rounded-lg border border-line bg-surface px-2.5 text-[13px] text-muted transition-colors hover:border-line-strong"
            aria-label="Filter by label"
          >
            <option value="">All labels</option>
            {(labels.data?.labels ?? []).map((item) => (
              <option key={item.id} value={item.id}>
                {item.title}
              </option>
            ))}
          </select>
          <select
            value={assignee}
            onChange={(event) => {
              setAssignee(event.target.value);
              resetPage();
            }}
            className="h-9 rounded-lg border border-line bg-surface px-2.5 text-[13px] text-muted transition-colors hover:border-line-strong"
            aria-label="Filter by assignee"
          >
            <option value="">Anyone</option>
            {[
              ...new Set(
                (members.data?.members ?? []).map((member) => member.user.id)
              ),
            ].map((userId) => {
              const member = members.data?.members.find(
                (item) => item.user.id === userId
              );
              return member ? (
                <option key={userId} value={userId}>
                  {member.user.name}
                </option>
              ) : null;
            })}
          </select>
          <select
            value={milestone}
            onChange={(event) => {
              setMilestone(event.target.value);
              resetPage();
            }}
            className="h-9 rounded-lg border border-line bg-surface px-2.5 text-[13px] text-muted transition-colors hover:border-line-strong"
            aria-label="Filter by milestone"
          >
            <option value="">All milestones</option>
            {(milestones.data?.milestones ?? []).map((item) => (
              <option key={item.id} value={item.id}>
                {item.title}
              </option>
            ))}
          </select>
        </div>
      </div>

      <div className="flex min-h-[260px] flex-col overflow-hidden rounded-xl border border-line bg-surface shadow-card">
        <div className="flex-1">
          {issues.isLoading ? (
            <div className="divide-y divide-line">
              {[1, 2, 3, 4, 5].map((key) => (
                <div key={key} className="px-4 py-3.5">
                  <div className="h-4 w-72 rounded bg-elevated" />
                  <div className="mt-2 h-3 w-48 rounded bg-elevated" />
                </div>
              ))}
            </div>
          ) : issues.error ? (
            <div className="flex min-h-[212px] items-center justify-center px-5 text-[13px] text-muted">
              Could not load issues
            </div>
          ) : issues.data?.issues.length === 0 ? (
            <div className="flex min-h-[212px] flex-col items-center justify-center px-5 text-center">
              <CircleDot className="size-5 text-faint" strokeWidth={1.5} />
              <p className="mt-3 text-sm font-medium text-ink">
                No issues match these filters
              </p>
              <p className="mt-1 text-[13px] text-muted">
                {hasFilters
                  ? "Clear filters to see all issues"
                  : "Open a new issue to track work here"}
              </p>
              {hasFilters ? (
                <Button
                  type="button"
                  variant="secondary"
                  size="sm"
                  className="mt-4"
                  onClick={clearFilters}
                >
                  Clear filters
                </Button>
              ) : null}
            </div>
          ) : (
            <div className="divide-y divide-line">
              {issues.data?.issues.map((issue) => (
                <div
                  key={issue.id}
                  className="flex items-start gap-3 px-4 py-3 transition-colors hover:bg-elevated/60"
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
                      <Link
                        to={`${base}/issues/${issue.iid}`}
                        className="text-sm font-medium text-ink hover:text-accent"
                      >
                        {issue.title}
                      </Link>
                      {issue.confidential ? (
                        <Badge tone="red">Confidential</Badge>
                      ) : null}
                      {issue.labels.map((item) => (
                        <span
                          key={item.id}
                          className="rounded-md border px-1.5 py-0.5 text-xs leading-4"
                          style={{
                            borderColor: `${item.color}44`,
                            backgroundColor: `${item.color}14`,
                            color: item.color,
                          }}
                        >
                          {item.title}
                        </span>
                      ))}
                    </div>
                    <div className="mt-1 flex flex-wrap items-center gap-2 text-xs text-faint">
                      <span className="font-mono tabular-nums">
                        #{issue.iid}
                      </span>
                      <span>
                        opened {relativeTime(issue.createdAt)} by{" "}
                        {issue.author.name}
                      </span>
                      {issue.milestone ? (
                        <span className="text-blue">
                          {issue.milestone.title}
                        </span>
                      ) : null}
                      {issue.checklist.total > 0 ? (
                        <span className="inline-flex items-center gap-1 tabular-nums">
                          <ListChecks className="size-3.5" strokeWidth={1.5} />
                          {issue.checklist.completed}/{issue.checklist.total}
                        </span>
                      ) : null}
                    </div>
                  </div>
                  <div className="hidden shrink-0 items-center gap-2 sm:flex">
                    {issue.assignees.slice(0, 3).map((person) => (
                      <Avatar
                        key={person.id}
                        name={person.name}
                        src={person.image}
                        className="size-6"
                      />
                    ))}
                    <span className="w-24 shrink-0 whitespace-nowrap text-right text-xs tabular-nums text-faint">
                      {relativeTime(issue.updatedAt)}
                    </span>
                  </div>
                </div>
              ))}
            </div>
          )}
        </div>

        <div className="flex items-center justify-between border-t border-line bg-canvas/50 px-4 py-2">
          <span className="font-mono text-xs tabular-nums text-faint">
            Page {page} of {pages}
          </span>
          <div className="flex items-center gap-1">
            <Button
              variant="ghost"
              size="icon-sm"
              onClick={() => setPage(Math.max(1, page - 1))}
              disabled={page <= 1}
              aria-label="Previous page"
            >
              <ChevronLeft className="size-4" strokeWidth={1.5} />
            </Button>
            <Button
              variant="ghost"
              size="icon-sm"
              onClick={() => setPage(Math.min(pages, page + 1))}
              disabled={page >= pages}
              aria-label="Next page"
            >
              <ChevronRight className="size-4" strokeWidth={1.5} />
            </Button>
          </div>
        </div>
      </div>
    </div>
  );
}
