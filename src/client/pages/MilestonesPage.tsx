import { useMutation, useQueryClient } from "@tanstack/react-query";
import {
  ArrowLeft,
  Calendar,
  CircleDot,
  Loader2,
  Pencil,
  Plus,
  Trash2,
} from "lucide-react";
import { useState } from "react";
import { Link, useParams } from "react-router-dom";
import { toast } from "sonner";
import { useConfirm } from "@/components/ConfirmDialog";
import { EmptyState } from "@/components/EmptyState";
import { ErrorState } from "@/components/FeedbackState";
import { PageHeader } from "@/components/PageHeader";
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
import { Textarea } from "@/components/ui/textarea";
import { api, errorMessage } from "@/lib/api";
import { useMilestones } from "@/lib/queries";
import type { ProjectMilestone } from "@/lib/types";
import { canManageMilestones } from "@shared/permissions";
import { formatWorkState, shortDate } from "@/lib/utils";
import { useProjectContext } from "./ProjectLayout";

export function MilestonesPage() {
  const confirm = useConfirm();
  const { groupSlug = "", projectSlug = "" } = useParams();
  const context = useProjectContext();
  const queryClient = useQueryClient();
  const milestones = useMilestones(groupSlug, projectSlug);
  const [dialogOpen, setDialogOpen] = useState(false);
  const [editing, setEditing] = useState<ProjectMilestone | null>(null);
  const [title, setTitle] = useState("");
  const [description, setDescription] = useState("");
  const [dueDate, setDueDate] = useState("");
  const [state, setState] = useState<"active" | "closed">("active");
  const base = `/groups/${groupSlug}/${projectSlug}`;
  const apiBase = `/groups/${groupSlug}/projects/${projectSlug}`;
  const canManage = canManageMilestones(context.project.role);

  function openCreate() {
    setEditing(null);
    setTitle("");
    setDescription("");
    setDueDate("");
    setState("active");
    setDialogOpen(true);
  }

  function openEdit(milestone: ProjectMilestone) {
    setEditing(milestone);
    setTitle(milestone.title);
    setDescription(milestone.description);
    setDueDate(milestone.dueDate ?? "");
    setState(milestone.state);
    setDialogOpen(true);
  }

  async function refresh() {
    await Promise.all([
      queryClient.invalidateQueries({
        queryKey: ["milestones", groupSlug, projectSlug],
      }),
      queryClient.invalidateQueries({
        queryKey: ["issues", groupSlug, projectSlug],
      }),
    ]);
  }

  const save = useMutation({
    mutationFn: () =>
      editing
        ? api.patch(`${apiBase}/milestones/${editing.id}`, {
            title,
            description,
            dueDate: dueDate || null,
            state,
          })
        : api.post(`${apiBase}/milestones`, {
            title,
            description,
            dueDate: dueDate || null,
          }),
    onSuccess: async () => {
      toast.success(editing ? "Milestone updated" : "Milestone created");
      setDialogOpen(false);
      await refresh();
    },
    onError: (error) => toast.error(errorMessage(error)),
  });

  const remove = useMutation({
    mutationFn: (id: string) => api.delete(`${apiBase}/milestones/${id}`),
    onSuccess: async () => {
      toast.success("Milestone deleted");
      await refresh();
    },
    onError: (error) => toast.error(errorMessage(error)),
  });

  return (
    <div className="space-y-5">
      <PageHeader
        breadcrumb={
          <Link
            to={`${base}/issues`}
            className="inline-flex min-h-9 items-center gap-1.5 text-xs font-medium text-muted hover:text-ink"
          >
            <ArrowLeft className="size-3.5" strokeWidth={1.5} />
            Issues
          </Link>
        }
        title="Milestones"
        meta={`${milestones.data?.milestones.length ?? 0} total`}
        actions={
          canManage ? (
            <Button variant="primary" onClick={openCreate}>
              <Plus className="size-4" strokeWidth={1.5} />
              New milestone
            </Button>
          ) : null
        }
      />

      {milestones.isLoading ? (
        <div className="grid gap-4 md:grid-cols-2">
          {[1, 2].map((key) => (
            <div key={key} className="h-44 rounded-xl bg-elevated" />
          ))}
        </div>
      ) : milestones.error ? (
        <ErrorState
          title="Could not load milestones"
          onRetry={() => void milestones.refetch()}
        />
      ) : (milestones.data?.milestones.length ?? 0) === 0 ? (
        <EmptyState
          icon={CircleDot}
          title="No milestones yet"
          description="Milestones group issues around a shared target release date."
          action={
            canManage ? (
              <Button variant="primary" onClick={openCreate}>
                <Plus className="size-4" strokeWidth={1.5} />
                New milestone
              </Button>
            ) : null
          }
        />
      ) : (
        <div className="grid gap-4 md:grid-cols-2">
          {milestones.data?.milestones.map((milestone) => {
            const progress = milestone.stats.total
              ? (milestone.stats.closed / milestone.stats.total) * 100
              : 0;
            return (
              <div
                key={milestone.id}
                className="rounded-xl border border-line bg-surface p-6 shadow-card"
              >
                <div className="flex items-start justify-between gap-3">
                  <div className="min-w-0">
                    <div className="flex flex-wrap items-center gap-2">
                      <h2 className="text-base font-medium text-ink">
                        {milestone.title}
                      </h2>
                      <Badge
                        tone={
                          milestone.state === "active" ? "green" : "neutral"
                        }
                      >
                        {formatWorkState(milestone.state)}
                      </Badge>
                    </div>
                    {milestone.description ? (
                      <p className="mt-1.5 line-clamp-2 text-[13px] leading-5 text-muted">
                        {milestone.description}
                      </p>
                    ) : null}
                  </div>
                  {canManage ? (
                    <div className="flex shrink-0 items-center gap-1">
                      <Button
                        variant="ghost"
                        size="icon"
                        onClick={() => openEdit(milestone)}
                        aria-label={`Edit ${milestone.title}`}
                      >
                        <Pencil className="size-4" strokeWidth={1.5} />
                      </Button>
                      <Button
                        variant="ghost"
                        size="icon"
                        onClick={() => {
                          void confirm({
                            title: `Delete ${milestone.title}?`,
                            description:
                              "Issues keep their history, and this milestone is cleared from them.",
                            confirmLabel: "Delete milestone",
                            tone: "danger",
                          }).then((accepted) => {
                            if (accepted) remove.mutate(milestone.id);
                          });
                        }}
                        aria-label={`Delete ${milestone.title}`}
                      >
                        <Trash2 className="size-4" strokeWidth={1.5} />
                      </Button>
                    </div>
                  ) : null}
                </div>

                <div className="mt-4">
                  <div className="flex items-center justify-between text-xs text-muted">
                    <span className="tabular-nums">
                      {milestone.stats.closed}/{milestone.stats.total} issues
                      closed
                    </span>
                    <span className="font-mono tabular-nums">
                      {Math.round(progress)}%
                    </span>
                  </div>
                  <div className="mt-2 h-1.5 overflow-hidden rounded-full bg-canvas">
                    <div
                      className="h-full rounded-full bg-green transition-[width]"
                      style={{ width: `${progress}%` }}
                    />
                  </div>
                </div>

                <div className="mt-4 flex items-center gap-3 border-t border-line pt-3.5 text-xs text-faint">
                  <span className="flex items-center gap-1.5">
                    <Calendar className="size-3.5" strokeWidth={1.5} />
                    {milestone.dueDate
                      ? shortDate(milestone.dueDate)
                      : "No due date"}
                  </span>
                  <span>·</span>
                  <span className="tabular-nums">
                    {milestone.stats.open} open
                  </span>
                </div>
              </div>
            );
          })}
        </div>
      )}

      <Dialog open={dialogOpen} onOpenChange={setDialogOpen}>
        <DialogContent>
          <DialogHeader>
            <DialogTitle>
              {editing ? "Edit milestone" : "New milestone"}
            </DialogTitle>
            <DialogDescription>
              Issues can be assigned to one milestone at a time
            </DialogDescription>
          </DialogHeader>
          <form
            onSubmit={(event) => {
              event.preventDefault();
              save.mutate();
            }}
            className="space-y-4"
          >
            <div className="space-y-1.5">
              <Label htmlFor="milestone-title">Title</Label>
              <Input
                id="milestone-title"
                autoFocus
                required
                value={title}
                onChange={(event) => setTitle(event.target.value)}
                placeholder="v1.0"
              />
            </div>
            <div className="space-y-1.5">
              <Label htmlFor="milestone-description">Description</Label>
              <Textarea
                id="milestone-description"
                rows={3}
                value={description}
                onChange={(event) => setDescription(event.target.value)}
              />
            </div>
            <div className="grid gap-4 sm:grid-cols-2">
              <div className="space-y-1.5">
                <Label htmlFor="milestone-due">Due date</Label>
                <Input
                  id="milestone-due"
                  type="date"
                  value={dueDate}
                  onChange={(event) => setDueDate(event.target.value)}
                />
              </div>
              {editing ? (
                <div className="space-y-1.5">
                  <Label htmlFor="milestone-state">State</Label>
                  <Select
                    id="milestone-state"
                    value={state}
                    onChange={(event) =>
                      setState(event.target.value as "active" | "closed")
                    }
                  >
                    <option value="active">Active</option>
                    <option value="closed">Closed</option>
                  </Select>
                </div>
              ) : null}
            </div>
            <DialogFooter>
              <Button
                type="button"
                variant="ghost"
                onClick={() => setDialogOpen(false)}
              >
                Cancel
              </Button>
              <Button
                type="submit"
                variant="primary"
                disabled={save.isPending || !title.trim()}
              >
                {save.isPending ? (
                  <Loader2 className="size-4 animate-spin" />
                ) : null}
                {editing ? "Save milestone" : "Create milestone"}
              </Button>
            </DialogFooter>
          </form>
        </DialogContent>
      </Dialog>
    </div>
  );
}
