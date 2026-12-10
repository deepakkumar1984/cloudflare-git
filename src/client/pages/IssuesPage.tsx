import {
  CheckCircle2,
  ChevronLeft,
  ChevronRight,
  CircleDot,
  Clock,
  ListChecks,
  MoreHorizontal,
  Plus,
  Search,
  SlidersHorizontal,
  Tag,
  X,
} from "lucide-react";
import { useDeferredValue, useState } from "react";
import { Link, useParams } from "react-router-dom";
import { EmptyState } from "@/components/EmptyState";
import { ErrorState, ListSkeleton } from "@/components/FeedbackState";
import { PageHeader } from "@/components/PageHeader";
import { NewIssueDialog } from "@/components/QuickCreateDialogs";
import { Avatar } from "@/components/ui/avatar";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import {
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuItem,
  DropdownMenuTrigger,
} from "@/components/ui/dropdown-menu";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { Select } from "@/components/ui/select";
import {
  useIssues,
  useLabels,
  useMilestones,
  useProjectMembers,
} from "@/lib/queries";
import { canCreateIssue } from "@shared/permissions";
import { cn, formatWorkState, relativeTime } from "@/lib/utils";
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
    <div className="inline-flex shrink-0 rounded-xl border border-line bg-elevated p-1">
      {options.map((option) => (
        <button
          key={option.value}
          type="button"
          onClick={() => onChange(option.value)}
          className={cn(
            "flex min-h-9 items-center gap-1.5 rounded-lg px-3 text-[13px] font-medium transition-colors",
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
  const [filtersOpen, setFiltersOpen] = useState(false);
  const [newIssueOpen, setNewIssueOpen] = useState(false);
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

  const activeFilterCount = [label, assignee, milestone].filter(Boolean).length;
  const hasFilters = Boolean(query.trim() || activeFilterCount > 0);

  function clearFilters() {
    setQuery("");
    setLabel("");
    setAssignee("");
    setMilestone("");
    setPage(1);
  }

  return (
    <div className="space-y-5">
      <PageHeader
        title="Issues"
        meta={`${total} ${state === "all" ? "total" : formatWorkState(state).toLowerCase()}`}
        actions={
          <>
            <DropdownMenu>
              <DropdownMenuTrigger asChild>
                <Button
                  variant="secondary"
                  aria-label="Manage labels and milestones"
                >
                  <MoreHorizontal className="size-4" strokeWidth={1.5} />
                  Organize
                </Button>
              </DropdownMenuTrigger>
              <DropdownMenuContent align="end">
                <DropdownMenuItem asChild>
                  <Link to={`${base}/labels`}>
                    <Tag className="size-4" strokeWidth={1.5} />
                    Labels
                  </Link>
                </DropdownMenuItem>
                <DropdownMenuItem asChild>
                  <Link to={`${base}/milestones`}>
                    <Clock className="size-4" strokeWidth={1.5} />
                    Milestones
                  </Link>
                </DropdownMenuItem>
              </DropdownMenuContent>
            </DropdownMenu>

            {canCreate ? (
              <Button variant="primary" onClick={() => setNewIssueOpen(true)}>
                <Plus className="size-4" strokeWidth={1.5} />
                New issue
              </Button>
            ) : null}
          </>
        }
      />

      <div className="space-y-3">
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
              className="pointer-events-none absolute left-3.5 top-1/2 size-4 -translate-y-1/2 text-faint"
              strokeWidth={1.5}
            />
            <Input
              value={query}
              onChange={(event) => {
                setQuery(event.target.value);
                resetPage();
              }}
              placeholder="Search issues"
              className="pl-10 pr-11"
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
                className="absolute right-0.5 top-1/2 flex size-10 -translate-y-1/2 items-center justify-center rounded-md text-faint hover:text-ink"
              >
                <X className="size-4" strokeWidth={1.5} />
              </button>
            ) : null}
          </div>
          <Button
            type="button"
            variant={activeFilterCount > 0 ? "outline" : "secondary"}
            className={cn(
              activeFilterCount > 0 &&
                "border-accent/30 bg-accent-soft text-accent-strong"
            )}
            onClick={() => setFiltersOpen((openNow) => !openNow)}
          >
            <SlidersHorizontal className="size-4" strokeWidth={1.5} />
            Filters
            {activeFilterCount > 0 ? (
              <span className="font-mono text-xs tabular-nums">
                ({activeFilterCount})
              </span>
            ) : null}
          </Button>
        </div>

        {filtersOpen ? (
          <div className="grid gap-3 rounded-xl border border-line bg-surface p-4 shadow-card sm:grid-cols-3">
            <div className="space-y-1.5">
              <Label htmlFor="filter-label">Label</Label>
              <Select
                id="filter-label"
                value={label}
                onChange={(event) => {
                  setLabel(event.target.value);
                  resetPage();
                }}
                aria-label="Filter by label"
              >
                <option value="">All labels</option>
                {(labels.data?.labels ?? []).map((item) => (
                  <option key={item.id} value={item.id}>
                    {item.title}
                  </option>
                ))}
              </Select>
            </div>
            <div className="space-y-1.5">
              <Label htmlFor="filter-assignee">Assignee</Label>
              <Select
                id="filter-assignee"
                value={assignee}
                onChange={(event) => {
                  setAssignee(event.target.value);
                  resetPage();
                }}
                aria-label="Filter by assignee"
              >
                <option value="">Anyone</option>
                {[
                  ...new Set(
                    (members.data?.members ?? []).map(
                      (member) => member.user.id
                    )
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
              </Select>
            </div>
            <div className="space-y-1.5">
              <Label htmlFor="filter-milestone">Milestone</Label>
              <Select
                id="filter-milestone"
                value={milestone}
                onChange={(event) => {
                  setMilestone(event.target.value);
                  resetPage();
                }}
                aria-label="Filter by milestone"
              >
                <option value="">All milestones</option>
                {(milestones.data?.milestones ?? []).map((item) => (
                  <option key={item.id} value={item.id}>
                    {item.title}
                  </option>
                ))}
              </Select>
            </div>
            {hasFilters ? (
              <div className="flex justify-end sm:col-span-3">
                <Button type="button" variant="ghost" onClick={clearFilters}>
                  Clear all filters
                </Button>
              </div>
            ) : null}
          </div>
        ) : null}
      </div>

      {issues.isLoading ? (
        <ListSkeleton rows={5} />
      ) : issues.error ? (
        <ErrorState
          title="Could not load issues"
          onRetry={() => void issues.refetch()}
        />
      ) : issues.data?.issues.length === 0 ? (
        <EmptyState
          icon={CircleDot}
          title={hasFilters ? "No matching issues" : "No issues yet"}
          description={
            hasFilters
              ? "Clear your filters to see all issues in this project."
              : "Open an issue to track bugs, tasks, or feature ideas."
          }
          action={
            hasFilters ? (
              <Button variant="secondary" onClick={clearFilters}>
                Clear filters
              </Button>
            ) : canCreate ? (
              <Button variant="primary" onClick={() => setNewIssueOpen(true)}>
                <Plus className="size-4" strokeWidth={1.5} />
                New issue
              </Button>
            ) : null
          }
        />
      ) : (
        <div className="overflow-hidden rounded-xl border border-line bg-surface shadow-card">
          <div className="divide-y divide-line">
            {issues.data?.issues.map((issue) => (
              <div
                key={issue.id}
                className="flex items-start gap-3.5 px-5 py-3.5 transition-colors hover:bg-elevated/50"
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
                        className="rounded-md border px-2 py-0.5 text-xs leading-4"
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
                    <span className="font-mono tabular-nums">#{issue.iid}</span>
                    <span>
                      opened {relativeTime(issue.createdAt)} by{" "}
                      {issue.author.name}
                    </span>
                    {issue.milestone ? (
                      <span className="text-blue">{issue.milestone.title}</span>
                    ) : null}
                    {issue.checklist.total > 0 ? (
                      <span className="inline-flex items-center gap-1 tabular-nums">
                        <ListChecks className="size-3.5" strokeWidth={1.5} />
                        {issue.checklist.completed}/{issue.checklist.total}
                      </span>
                    ) : null}
                  </div>
                </div>
                <div className="hidden shrink-0 items-center gap-2.5 sm:flex">
                  {issue.assignees.slice(0, 3).map((person) => (
                    <Avatar
                      key={person.id}
                      name={person.name}
                      src={person.image}
                      className="size-7"
                    />
                  ))}
                  <span className="w-24 shrink-0 whitespace-nowrap text-right text-xs tabular-nums text-faint">
                    {relativeTime(issue.updatedAt)}
                  </span>
                </div>
              </div>
            ))}
          </div>

          {pages > 1 ? (
            <div className="flex items-center justify-between border-t border-line bg-canvas/50 px-5 py-2">
              <span className="font-mono text-xs tabular-nums text-faint">
                Page {page} of {pages}
              </span>
              <div className="flex items-center gap-1">
                <Button
                  variant="ghost"
                  size="icon"
                  onClick={() => setPage(Math.max(1, page - 1))}
                  disabled={page <= 1}
                  aria-label="Previous page"
                >
                  <ChevronLeft className="size-4" strokeWidth={1.5} />
                </Button>
                <Button
                  variant="ghost"
                  size="icon"
                  onClick={() => setPage(Math.min(pages, page + 1))}
                  disabled={page >= pages}
                  aria-label="Next page"
                >
                  <ChevronRight className="size-4" strokeWidth={1.5} />
                </Button>
              </div>
            </div>
          ) : null}
        </div>
      )}

      <NewIssueDialog
        open={newIssueOpen}
        onOpenChange={setNewIssueOpen}
        groupSlug={groupSlug}
        projectSlug={projectSlug}
      />
    </div>
  );
}
