import { useMutation, useQueryClient } from "@tanstack/react-query";
import { ArrowLeft, Check, Loader2 } from "lucide-react";
import { useState, type FormEvent } from "react";
import { Link, useNavigate, useParams } from "react-router-dom";
import { toast } from "sonner";
import { ErrorState } from "@/components/FeedbackState";
import { Markdown } from "@/components/Markdown";
import { PageHeader } from "@/components/PageHeader";
import { Avatar } from "@/components/ui/avatar";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { Select } from "@/components/ui/select";
import { Textarea } from "@/components/ui/textarea";
import { api, errorMessage } from "@/lib/api";
import { useLabels, useMilestones, useProjectMembers } from "@/lib/queries";
import type { Issue } from "@/lib/types";
import { canCreateIssue } from "@shared/permissions";
import { cn } from "@/lib/utils";
import { useProjectContext } from "./ProjectLayout";

export function NewIssuePage() {
  const { groupSlug = "", projectSlug = "" } = useParams();
  const context = useProjectContext();
  const navigate = useNavigate();
  const queryClient = useQueryClient();
  const labels = useLabels(groupSlug, projectSlug);
  const milestones = useMilestones(groupSlug, projectSlug);
  const members = useProjectMembers(groupSlug, projectSlug);
  const [title, setTitle] = useState("");
  const [description, setDescription] = useState("");
  const [preview, setPreview] = useState(false);
  const [labelIds, setLabelIds] = useState<string[]>([]);
  const [assigneeIds, setAssigneeIds] = useState<string[]>([]);
  const [milestoneId, setMilestoneId] = useState("");
  const [dueDate, setDueDate] = useState("");
  const [confidential, setConfidential] = useState(false);
  const base = `/groups/${groupSlug}/${projectSlug}`;

  const mutation = useMutation({
    mutationFn: () =>
      api.post<{ issue: Issue }>(
        `/groups/${groupSlug}/projects/${projectSlug}/issues`,
        {
          title,
          description,
          labelIds,
          assigneeIds,
          milestoneId: milestoneId || null,
          dueDate: dueDate || null,
          confidential,
        }
      ),
    onSuccess: async ({ issue }) => {
      await Promise.all([
        queryClient.invalidateQueries({
          queryKey: ["issues", groupSlug, projectSlug],
        }),
        queryClient.invalidateQueries({
          queryKey: ["board", groupSlug, projectSlug],
        }),
        queryClient.invalidateQueries({
          queryKey: ["project", groupSlug, projectSlug],
        }),
        queryClient.invalidateQueries({ queryKey: ["dashboard"] }),
      ]);
      toast.success("Issue opened");
      navigate(`${base}/issues/${issue.iid}`);
    },
    onError: (error) => toast.error(errorMessage(error)),
  });

  if (!canCreateIssue(context.project.role)) {
    return (
      <ErrorState
        title="Reporter access required"
        description="You can view issues but cannot open a new one."
        action={
          <Button asChild variant="secondary">
            <Link to={`${base}/issues`}>Back to issues</Link>
          </Button>
        }
      />
    );
  }

  function submit(event: FormEvent) {
    event.preventDefault();
    if (!title.trim()) return;
    mutation.mutate();
  }

  const projectMembers = [
    ...new Map(
      (members.data?.members ?? []).map((member) => [
        member.user.id,
        member.user,
      ])
    ).values(),
  ];

  return (
    <div className="space-y-6">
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
        title="New issue"
      />

      <form
        onSubmit={submit}
        className="grid gap-6 xl:grid-cols-[minmax(0,1.5fr)_minmax(320px,0.75fr)]"
      >
        <div className="space-y-5">
          <div className="space-y-1.5">
            <Label htmlFor="issue-title">Title</Label>
            <Input
              id="issue-title"
              autoFocus
              required
              maxLength={255}
              value={title}
              onChange={(event) => setTitle(event.target.value)}
              placeholder="Short, specific summary"
            />
          </div>

          <div className="overflow-hidden rounded-xl border border-line bg-surface shadow-card">
            <div className="flex items-center justify-between border-b border-line px-5 py-2.5">
              <span className="mono-label">Description</span>
              <div className="flex rounded-lg border border-line bg-elevated p-0.5">
                <button
                  type="button"
                  onClick={() => setPreview(false)}
                  className={cn(
                    "min-h-8 rounded-md px-3 text-xs font-medium",
                    !preview
                      ? "bg-surface text-ink shadow-card"
                      : "text-muted hover:text-ink"
                  )}
                >
                  Write
                </button>
                <button
                  type="button"
                  onClick={() => setPreview(true)}
                  className={cn(
                    "min-h-8 rounded-md px-3 text-xs font-medium",
                    preview
                      ? "bg-surface text-ink shadow-card"
                      : "text-muted hover:text-ink"
                  )}
                >
                  Preview
                </button>
              </div>
            </div>
            {preview ? (
              <div className="min-h-60 px-5 py-4">
                {description ? (
                  <Markdown>{description}</Markdown>
                ) : (
                  <p className="text-sm text-faint">Nothing to preview yet.</p>
                )}
              </div>
            ) : (
              <Textarea
                value={description}
                onChange={(event) => setDescription(event.target.value)}
                rows={12}
                maxLength={100_000}
                placeholder={
                  "## Context\n\nWhat is happening?\n\n## Acceptance\n\n- [ ] First step\n- [ ] Second step"
                }
                className="min-h-60 rounded-none border-0 bg-transparent px-5 py-4 focus-visible:ring-0"
              />
            )}
          </div>
        </div>

        <aside className="space-y-4">
          <div className="space-y-4 rounded-xl border border-line bg-surface p-5 shadow-card">
            <div className="grid gap-4 sm:grid-cols-2 xl:grid-cols-1">
              <div className="space-y-1.5">
                <Label htmlFor="issue-milestone">Milestone</Label>
                <Select
                  id="issue-milestone"
                  value={milestoneId}
                  onChange={(event) => setMilestoneId(event.target.value)}
                >
                  <option value="">None</option>
                  {(milestones.data?.milestones ?? []).map((milestone) => (
                    <option key={milestone.id} value={milestone.id}>
                      {milestone.title}
                    </option>
                  ))}
                </Select>
              </div>
              <div className="space-y-1.5">
                <Label htmlFor="issue-due">Due date</Label>
                <Input
                  id="issue-due"
                  type="date"
                  value={dueDate}
                  onChange={(event) => setDueDate(event.target.value)}
                />
              </div>
            </div>

            <div className="space-y-2 border-t border-line pt-4">
              <Label>Labels</Label>
              <div className="flex flex-wrap gap-1.5">
                {(labels.data?.labels ?? []).map((label) => {
                  const checked = labelIds.includes(label.id);
                  return (
                    <button
                      key={label.id}
                      type="button"
                      onClick={() =>
                        setLabelIds((current) =>
                          checked
                            ? current.filter((id) => id !== label.id)
                            : [...current, label.id]
                        )
                      }
                      className={cn(
                        "inline-flex min-h-9 items-center gap-1.5 rounded-lg border px-2.5 text-xs font-medium transition-colors",
                        checked
                          ? "border-accent bg-accent-soft text-accent-strong"
                          : "border-line bg-surface text-muted hover:text-ink"
                      )}
                    >
                      <span
                        className="size-2 rounded-full"
                        style={{ backgroundColor: label.color }}
                      />
                      {label.title}
                      {checked ? <Check className="size-3.5" /> : null}
                    </button>
                  );
                })}
                {(labels.data?.labels ?? []).length === 0 ? (
                  <p className="text-xs text-faint">No labels yet.</p>
                ) : null}
              </div>
            </div>

            <div className="space-y-2 border-t border-line pt-4">
              <Label>Assignees</Label>
              <div className="max-h-36 space-y-1 overflow-y-auto">
                {projectMembers.map((member) => {
                  const checked = assigneeIds.includes(member.id);
                  return (
                    <button
                      key={member.id}
                      type="button"
                      onClick={() =>
                        setAssigneeIds((current) =>
                          checked
                            ? current.filter((id) => id !== member.id)
                            : [...current, member.id]
                        )
                      }
                      className={cn(
                        "flex min-h-10 w-full items-center gap-2.5 rounded-lg px-2.5 text-left transition-colors",
                        checked ? "bg-elevated" : "hover:bg-canvas"
                      )}
                    >
                      <Avatar
                        name={member.name}
                        src={member.image}
                        className="size-6"
                      />
                      <span className="min-w-0 flex-1 truncate text-sm text-ink">
                        {member.name}
                      </span>
                      {checked ? (
                        <Check
                          className="size-4 text-accent"
                          strokeWidth={1.5}
                        />
                      ) : null}
                    </button>
                  );
                })}
                {projectMembers.length === 0 ? (
                  <p className="text-xs text-faint">No assignable members.</p>
                ) : null}
              </div>
            </div>

            <label className="flex min-h-10 cursor-pointer items-center gap-2.5 border-t border-line pt-4 text-xs leading-5 text-muted">
              <input
                type="checkbox"
                checked={confidential}
                onChange={(event) => setConfidential(event.target.checked)}
                className="size-4 accent-[var(--accent)]"
              />
              Confidential (visible to reporters and above)
            </label>
          </div>

          <Button
            type="submit"
            variant="primary"
            size="lg"
            className="w-full"
            disabled={mutation.isPending || !title.trim()}
          >
            {mutation.isPending ? (
              <Loader2 className="size-4 animate-spin" />
            ) : null}
            Open issue
          </Button>
        </aside>
      </form>
    </div>
  );
}
