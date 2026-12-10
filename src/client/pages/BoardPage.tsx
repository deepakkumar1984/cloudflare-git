import { useMutation, useQueryClient } from "@tanstack/react-query";
import { GripVertical, Loader2, Plus, Trash2 } from "lucide-react";
import { useState } from "react";
import { Link, useParams } from "react-router-dom";
import { toast } from "sonner";
import { useConfirm } from "@/components/ConfirmDialog";
import { ErrorState } from "@/components/FeedbackState";
import { PageHeader } from "@/components/PageHeader";
import { NewIssueDialog } from "@/components/QuickCreateDialogs";
import { Avatar } from "@/components/ui/avatar";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogTitle,
} from "@/components/ui/dialog";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { Select } from "@/components/ui/select";
import { api, errorMessage } from "@/lib/api";
import { useBoard, useLabels } from "@/lib/queries";
import type { BoardIssue, BoardList } from "@/lib/types";
import { canCreateIssue } from "@shared/permissions";
import { cn, relativeTime } from "@/lib/utils";
import { useProjectContext } from "./ProjectLayout";

function BoardCard({
  issue,
  groupSlug,
  projectSlug,
  draggable,
  onDragStart,
}: {
  issue: BoardIssue;
  groupSlug: string;
  projectSlug: string;
  draggable: boolean;
  onDragStart: (issue: BoardIssue) => void;
}) {
  return (
    <div
      draggable={draggable}
      onDragStart={(event) => {
        event.dataTransfer.effectAllowed = "move";
        event.dataTransfer.setData("text/plain", issue.id);
        onDragStart(issue);
      }}
      className="group rounded-xl border border-line bg-surface p-3.5 shadow-card transition-colors hover:border-line-strong"
    >
      <div className="flex items-start gap-2">
        <GripVertical
          className={cn(
            "mt-0.5 size-4 shrink-0 text-faint",
            draggable ? "cursor-grab opacity-60" : "opacity-0"
          )}
          strokeWidth={1.5}
        />
        <div className="min-w-0 flex-1">
          <Link
            to={`/groups/${groupSlug}/${projectSlug}/issues/${issue.iid}`}
            className="line-clamp-2 text-[13px] font-medium leading-5 text-ink hover:text-accent"
          >
            {issue.title}
          </Link>
          {issue.labels.length > 0 ? (
            <div className="mt-2 flex flex-wrap gap-1.5">
              {issue.labels.slice(0, 3).map((label) => (
                <span
                  key={label.id}
                  className="rounded-md px-1.5 py-0.5 text-xs leading-4"
                  style={{
                    backgroundColor: `${label.color}18`,
                    color: label.color,
                  }}
                >
                  {label.title}
                </span>
              ))}
            </div>
          ) : null}
          <div className="mt-2.5 flex items-center justify-between">
            <div className="flex -space-x-1">
              {issue.assignees.slice(0, 3).map((person) => (
                <Avatar
                  key={person.id}
                  name={person.name}
                  src={person.image}
                  className="size-6 border-2 border-surface"
                />
              ))}
            </div>
            <span className="font-mono text-xs tabular-nums text-faint">
              #{issue.iid} · {relativeTime(issue.updatedAt)}
            </span>
          </div>
        </div>
      </div>
    </div>
  );
}

export function BoardPage() {
  const confirm = useConfirm();
  const { groupSlug = "", projectSlug = "" } = useParams();
  const context = useProjectContext();
  const queryClient = useQueryClient();
  const board = useBoard(groupSlug, projectSlug);
  const labels = useLabels(groupSlug, projectSlug);
  const [dragging, setDragging] = useState<BoardIssue | null>(null);
  const [overList, setOverList] = useState<string | null>(null);
  const [addOpen, setAddOpen] = useState(false);
  const [newIssueOpen, setNewIssueOpen] = useState(false);
  const [columnName, setColumnName] = useState("");
  const [columnLabel, setColumnLabel] = useState("");
  const base = `/groups/${groupSlug}/${projectSlug}`;
  const apiBase = `/groups/${groupSlug}/projects/${projectSlug}`;
  const canMove = canCreateIssue(context.project.role);

  async function refresh() {
    await Promise.all([
      queryClient.invalidateQueries({
        queryKey: ["board", groupSlug, projectSlug],
      }),
      queryClient.invalidateQueries({
        queryKey: ["issues", groupSlug, projectSlug],
      }),
    ]);
  }

  const move = useMutation({
    mutationFn: ({ iid, boardListId }: { iid: number; boardListId: string }) =>
      api.post(`${apiBase}/issues/${iid}/move`, { boardListId }),
    onSuccess: async () => {
      await refresh();
    },
    onError: (error) => toast.error(errorMessage(error)),
  });

  const addColumn = useMutation({
    mutationFn: () =>
      api.post(`${apiBase}/boards/lists`, {
        name: columnName,
        labelId: columnLabel,
      }),
    onSuccess: async () => {
      toast.success("Board column created");
      setAddOpen(false);
      setColumnName("");
      setColumnLabel("");
      await Promise.all([
        refresh(),
        queryClient.invalidateQueries({
          queryKey: ["labels", groupSlug, projectSlug],
        }),
      ]);
    },
    onError: (error) => toast.error(errorMessage(error)),
  });

  const removeColumn = useMutation({
    mutationFn: (listId: string) =>
      api.delete(`${apiBase}/boards/lists/${listId}`),
    onSuccess: async () => {
      toast.success("Board column removed");
      await refresh();
    },
    onError: (error) => toast.error(errorMessage(error)),
  });

  if (board.isLoading) {
    return <div className="h-96 rounded-xl bg-elevated" />;
  }

  if (board.error || !board.data) {
    return (
      <ErrorState
        title="Could not load board"
        onRetry={() => void board.refetch()}
      />
    );
  }

  const usedLabels = new Set(board.data.lists.map((list) => list.label.id));
  const availableLabels = (labels.data?.labels ?? []).filter(
    (label) => !usedLabels.has(label.id)
  );

  function drop(list: BoardList) {
    if (!dragging) return;
    if (list.issues.some((issue) => issue.id === dragging.id)) return;
    move.mutate({ iid: dragging.iid, boardListId: list.id });
    setDragging(null);
    setOverList(null);
  }

  return (
    <div className="flex min-h-[calc(100dvh-13rem)] flex-col gap-5">
      <PageHeader
        title="Board"
        actions={
          <>
            <Button asChild variant="ghost">
              <Link to={`${base}/issues`}>List view</Link>
            </Button>
            {canMove ? (
              <Button variant="secondary" onClick={() => setNewIssueOpen(true)}>
                <Plus className="size-4" strokeWidth={1.5} />
                New issue
              </Button>
            ) : null}
            {board.data.canManage ? (
              <Button variant="primary" onClick={() => setAddOpen(true)}>
                <Plus className="size-4" strokeWidth={1.5} />
                Column
              </Button>
            ) : null}
          </>
        }
      />

      <div className="min-h-0 flex-1 overflow-x-auto pb-2">
        <div className="flex h-full min-h-[24rem] gap-4">
          {board.data.lists.map((list) => (
            <div
              key={list.id}
              onDragOver={(event) => {
                event.preventDefault();
                setOverList(list.id);
              }}
              onDragLeave={() => setOverList(null)}
              onDrop={(event) => {
                event.preventDefault();
                drop(list);
              }}
              className={cn(
                "flex w-80 shrink-0 flex-col rounded-xl border bg-elevated/45 transition-colors",
                overList === list.id
                  ? "border-accent/40 bg-accent-soft/40"
                  : "border-line"
              )}
            >
              <div className="flex items-center gap-2 border-b border-line px-3.5 py-2">
                <span
                  className="size-2.5 shrink-0 rounded-full"
                  style={{ backgroundColor: list.label.color }}
                />
                <span className="truncate text-sm font-medium text-ink">
                  {list.name}
                </span>
                <Badge tone="outline" className="ml-auto">
                  {list.issues.length}
                </Badge>
                {board.data.canManage ? (
                  <Button
                    variant="ghost"
                    size="icon"
                    aria-label={`Remove ${list.name} column`}
                    onClick={() => {
                      void confirm({
                        title: `Remove the ${list.name} column?`,
                        description:
                          "Issues stay in the project. They leave this column.",
                        confirmLabel: "Remove column",
                        tone: "danger",
                      }).then((accepted) => {
                        if (accepted) removeColumn.mutate(list.id);
                      });
                    }}
                  >
                    <Trash2 className="size-4" strokeWidth={1.5} />
                  </Button>
                ) : null}
              </div>
              <div className="flex-1 space-y-2.5 overflow-y-auto p-3">
                {list.issues.map((issue) => (
                  <BoardCard
                    key={issue.id}
                    issue={issue}
                    groupSlug={groupSlug}
                    projectSlug={projectSlug}
                    draggable={canMove}
                    onDragStart={setDragging}
                  />
                ))}
                {list.issues.length === 0 ? (
                  <div className="rounded-xl border border-dashed border-line px-3 py-8 text-center text-xs text-faint">
                    Drop an issue here
                  </div>
                ) : null}
              </div>
            </div>
          ))}

          {board.data.unlisted.length > 0 ? (
            <div className="flex w-80 shrink-0 flex-col rounded-xl border border-dashed border-line bg-surface/40">
              <div className="flex min-h-14 items-center gap-2 border-b border-line px-4">
                <span className="size-2.5 rounded-full bg-faint" />
                <span className="text-sm font-medium text-ink">No column</span>
                <Badge tone="outline" className="ml-auto">
                  {board.data.unlisted.length}
                </Badge>
              </div>
              <div className="flex-1 space-y-2.5 overflow-y-auto p-3">
                {board.data.unlisted.map((issue) => (
                  <BoardCard
                    key={issue.id}
                    issue={issue}
                    groupSlug={groupSlug}
                    projectSlug={projectSlug}
                    draggable={false}
                    onDragStart={setDragging}
                  />
                ))}
              </div>
            </div>
          ) : null}
        </div>
      </div>

      <Dialog open={addOpen} onOpenChange={setAddOpen}>
        <DialogContent>
          <DialogHeader>
            <DialogTitle>Add board column</DialogTitle>
            <DialogDescription>
              Each column is backed by a label. Moving a card swaps the column
              label automatically.
            </DialogDescription>
          </DialogHeader>
          <form
            onSubmit={(event) => {
              event.preventDefault();
              addColumn.mutate();
            }}
            className="space-y-4"
          >
            <div className="space-y-1.5">
              <Label htmlFor="column-name">Column name</Label>
              <Input
                id="column-name"
                value={columnName}
                onChange={(event) => setColumnName(event.target.value)}
                placeholder="Review"
                required
              />
            </div>
            <div className="space-y-1.5">
              <Label htmlFor="column-label">Label</Label>
              <Select
                id="column-label"
                value={columnLabel}
                onChange={(event) => setColumnLabel(event.target.value)}
                required
              >
                <option value="">Choose a label</option>
                {availableLabels.map((label) => (
                  <option key={label.id} value={label.id}>
                    {label.title}
                  </option>
                ))}
              </Select>
              {availableLabels.length === 0 ? (
                <p className="text-xs text-faint">
                  Every label already has a column. Create a label first.
                </p>
              ) : null}
            </div>
            <DialogFooter>
              <Button
                type="button"
                variant="ghost"
                onClick={() => setAddOpen(false)}
              >
                Cancel
              </Button>
              <Button
                type="submit"
                variant="primary"
                disabled={addColumn.isPending || !columnName || !columnLabel}
              >
                {addColumn.isPending ? (
                  <Loader2 className="size-4 animate-spin" />
                ) : null}
                Add column
              </Button>
            </DialogFooter>
          </form>
        </DialogContent>
      </Dialog>

      <NewIssueDialog
        open={newIssueOpen}
        onOpenChange={setNewIssueOpen}
        groupSlug={groupSlug}
        projectSlug={projectSlug}
      />
    </div>
  );
}
