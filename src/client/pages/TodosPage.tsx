import { useMutation, useQueryClient } from "@tanstack/react-query";
import {
  AtSign,
  Check,
  CircleDot,
  GitPullRequest,
  Inbox,
  Loader2,
  RotateCcw,
} from "lucide-react";
import { useState } from "react";
import { Link } from "react-router-dom";
import { toast } from "sonner";
import { EmptyState } from "@/components/EmptyState";
import { ErrorState, ListSkeleton } from "@/components/FeedbackState";
import { PageHeader } from "@/components/PageHeader";
import { Avatar } from "@/components/ui/avatar";
import { Button } from "@/components/ui/button";
import { api, errorMessage } from "@/lib/api";
import { useTodos } from "@/lib/queries";
import type { Todo } from "@/lib/types";
import { cn, relativeTime } from "@/lib/utils";

function todoText(todo: Todo): string {
  const ref =
    todo.targetType === "issue" ? `#${todo.targetIid}` : `!${todo.targetIid}`;
  const kind = todo.targetType === "issue" ? "issue" : "merge request";
  switch (todo.action) {
    case "assigned":
      return `assigned you to ${kind} ${ref}`;
    case "review_requested":
      return `requested your review on ${kind} ${ref}`;
    case "mentioned":
      return `mentioned you in a comment on ${kind} ${ref}`;
  }
}

function todoLink(todo: Todo): string {
  const section = todo.targetType === "issue" ? "issues" : "merge_requests";
  return `/groups/${todo.project.groupSlug}/${todo.project.slug}/${section}/${todo.targetIid}`;
}

function TodoIcon({ todo }: { todo: Todo }) {
  if (todo.action === "mentioned")
    return <AtSign className="size-4" strokeWidth={1.5} />;
  if (todo.targetType === "merge_request")
    return <GitPullRequest className="size-4" strokeWidth={1.5} />;
  return <CircleDot className="size-4" strokeWidth={1.5} />;
}

type ActionFilter = "all" | "review_requested" | "assigned" | "mentioned";

export function TodosPage() {
  const queryClient = useQueryClient();
  const [tab, setTab] = useState<"pending" | "done">("pending");
  const [actionFilter, setActionFilter] = useState<ActionFilter>("all");
  const todos = useTodos(tab);
  const list = todos.data?.todos ?? [];
  const pendingCount = todos.data?.pendingCount ?? 0;

  const filtered =
    actionFilter === "all"
      ? list
      : list.filter((item) => item.action === actionFilter);

  async function refresh() {
    await queryClient.invalidateQueries({ queryKey: ["todos"] });
  }

  const setState = useMutation({
    mutationFn: ({ id, state }: { id: string; state: "done" | "pending" }) =>
      api.post(`/todos/${id}/${state}`),
    onSuccess: refresh,
    onError: (error) => toast.error(errorMessage(error)),
  });

  const doneAll = useMutation({
    mutationFn: () => api.post("/todos/done-all"),
    onSuccess: async () => {
      toast.success("All items marked done");
      await refresh();
    },
    onError: (error) => toast.error(errorMessage(error)),
  });

  return (
    <div className="space-y-6">
      <PageHeader
        title="To do"
        meta={`${pendingCount} pending`}
        description="Review requests, issue assignments, and mentions waiting on you"
        actions={
          tab === "pending" && pendingCount > 0 ? (
            <Button
              variant="secondary"
              onClick={() => doneAll.mutate()}
              disabled={doneAll.isPending}
            >
              {doneAll.isPending ? (
                <Loader2 className="size-4 animate-spin" />
              ) : (
                <Check className="size-4" strokeWidth={1.5} />
              )}
              Mark all done
            </Button>
          ) : null
        }
      />

      <div className="flex flex-wrap items-center justify-between gap-3">
        <div className="inline-flex rounded-xl border border-line bg-elevated p-1">
          {(
            [
              ["pending", "Pending"],
              ["done", "Done"],
            ] as const
          ).map(([value, label]) => (
            <button
              key={value}
              type="button"
              onClick={() => setTab(value)}
              className={cn(
                "min-h-10 rounded-lg px-4 text-sm font-medium transition-colors",
                tab === value
                  ? "bg-surface text-ink shadow-card"
                  : "text-muted hover:text-ink"
              )}
            >
              {label}
            </button>
          ))}
        </div>

        <div className="flex flex-wrap items-center gap-1.5">
          {(
            [
              ["all", "All types"],
              ["review_requested", "Reviews"],
              ["assigned", "Assigned"],
              ["mentioned", "Mentions"],
            ] as const
          ).map(([value, label]) => (
            <button
              key={value}
              type="button"
              onClick={() => setActionFilter(value)}
              className={cn(
                "min-h-10 rounded-lg border px-3 text-xs font-medium transition-colors",
                actionFilter === value
                  ? "border-accent/30 bg-accent-soft text-accent-strong"
                  : "border-line bg-surface text-muted hover:border-line-strong hover:text-ink"
              )}
            >
              {label}
            </button>
          ))}
        </div>
      </div>

      <div className="min-h-[280px]">
        {todos.isLoading ? (
          <ListSkeleton rows={4} />
        ) : todos.error ? (
          <ErrorState
            title="Could not load to-do list"
            onRetry={() => void todos.refetch()}
          />
        ) : filtered.length === 0 ? (
          <EmptyState
            icon={Inbox}
            className="min-h-[240px]"
            title={
              actionFilter !== "all"
                ? "No matching items"
                : tab === "pending"
                  ? "All caught up"
                  : "No completed items"
            }
            description={
              actionFilter !== "all"
                ? "Switch back to all types to view other items."
                : tab === "pending"
                  ? "Assignments, review requests, and mentions appear here."
                  : "Items you mark done appear here."
            }
            action={
              actionFilter !== "all" ? (
                <Button
                  variant="secondary"
                  onClick={() => setActionFilter("all")}
                >
                  Show all types
                </Button>
              ) : null
            }
          />
        ) : (
          <div className="overflow-hidden rounded-xl border border-line bg-surface shadow-card">
            <div className="divide-y divide-line">
              {filtered.map((todo) => (
                <div
                  key={todo.id}
                  className="flex items-center gap-3.5 px-5 py-3.5 transition-colors hover:bg-elevated/50"
                >
                  {todo.actor ? (
                    <Avatar
                      name={todo.actor.name}
                      src={todo.actor.image}
                      className="size-9 shrink-0"
                    />
                  ) : (
                    <span className="flex size-9 shrink-0 items-center justify-center rounded-full border border-line bg-canvas text-faint">
                      <TodoIcon todo={todo} />
                    </span>
                  )}
                  <div className="min-w-0 flex-1">
                    <p className="truncate text-sm text-muted">
                      <span className="font-medium text-ink">
                        {todo.actor?.name ?? "Someone"}
                      </span>{" "}
                      {todoText(todo)}
                    </p>
                    <p className="mt-0.5 truncate text-xs tabular-nums text-faint">
                      <Link
                        to={todoLink(todo)}
                        className="font-medium text-muted hover:text-accent"
                      >
                        {todo.project.name}
                      </Link>{" "}
                      · {relativeTime(todo.createdAt)}
                    </p>
                  </div>
                  <Link
                    to={todoLink(todo)}
                    className="hidden min-h-11 shrink-0 items-center gap-1.5 rounded-lg px-2.5 font-mono text-xs tabular-nums text-muted transition-colors hover:bg-elevated hover:text-ink sm:flex"
                  >
                    <TodoIcon todo={todo} />
                    {todo.targetType === "issue" ? "#" : "!"}
                    {todo.targetIid}
                  </Link>
                  {todo.state === "pending" ? (
                    <Button
                      variant="ghost"
                      size="icon"
                      aria-label="Mark done"
                      title="Mark done"
                      disabled={setState.isPending}
                      onClick={() =>
                        setState.mutate({ id: todo.id, state: "done" })
                      }
                    >
                      <Check className="size-4" strokeWidth={1.5} />
                    </Button>
                  ) : (
                    <Button
                      variant="ghost"
                      size="icon"
                      aria-label="Restore to-do"
                      title="Restore"
                      disabled={setState.isPending}
                      onClick={() =>
                        setState.mutate({ id: todo.id, state: "pending" })
                      }
                    >
                      <RotateCcw className="size-4" strokeWidth={1.5} />
                    </Button>
                  )}
                </div>
              ))}
            </div>
          </div>
        )}
      </div>
    </div>
  );
}
