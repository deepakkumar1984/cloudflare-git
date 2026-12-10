import { useMutation, useQueryClient } from "@tanstack/react-query";
import {
  ArrowLeft,
  Calendar,
  CheckCircle2,
  CircleDot,
  Clock,
  ListChecks,
  Loader2,
  Lock,
  MessageSquare,
  Pencil,
  Send,
  Trash2,
} from "lucide-react";
import { useEffect, useState, type FormEvent } from "react";
import { Link, useParams } from "react-router-dom";
import { toast } from "sonner";
import { useConfirm } from "@/components/ConfirmDialog";
import { ErrorState } from "@/components/FeedbackState";
import { Markdown } from "@/components/Markdown";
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
import { Textarea } from "@/components/ui/textarea";
import { api, errorMessage } from "@/lib/api";
import {
  useIssue,
  useIssueNotes,
  useLabels,
  useMe,
  useMilestones,
  useProjectMembers,
} from "@/lib/queries";
import type { Issue } from "@/lib/types";
import { canComment, canDeleteNote } from "@shared/permissions";
import { extractChecklistItems } from "@shared/markdown";
import {
  cn,
  dateTime,
  formatWorkState,
  relativeTime,
  shortDate,
} from "@/lib/utils";
import { useProjectContext } from "./ProjectLayout";

function SidebarSection({
  title,
  children,
}: {
  title: string;
  children: React.ReactNode;
}) {
  return (
    <div className="border-b border-line px-5 py-4 last:border-b-0">
      <p className="mono-label mb-2.5">{title}</p>
      {children}
    </div>
  );
}

export function IssueDetailPage() {
  const confirm = useConfirm();
  const { groupSlug = "", projectSlug = "", iid = "" } = useParams();
  const issueNumber = Number(iid);
  const context = useProjectContext();
  const me = useMe();
  const queryClient = useQueryClient();
  const issueQuery = useIssue(groupSlug, projectSlug, issueNumber);
  const notesQuery = useIssueNotes(groupSlug, projectSlug, issueNumber);
  const labelsQuery = useLabels(groupSlug, projectSlug);
  const milestonesQuery = useMilestones(groupSlug, projectSlug);
  const membersQuery = useProjectMembers(groupSlug, projectSlug);
  const issue = issueQuery.data?.issue;

  const [editOpen, setEditOpen] = useState(false);
  const [editTitle, setEditTitle] = useState("");
  const [editDescription, setEditDescription] = useState("");
  const [editLabels, setEditLabels] = useState<string[]>([]);
  const [editAssignees, setEditAssignees] = useState<string[]>([]);
  const [editMilestone, setEditMilestone] = useState("");
  const [editDueDate, setEditDueDate] = useState("");
  const [editConfidential, setEditConfidential] = useState(false);

  const [comment, setComment] = useState("");
  const [commentPreview, setCommentPreview] = useState(false);
  const base = `/groups/${groupSlug}/${projectSlug}`;
  const apiBase = `/groups/${groupSlug}/projects/${projectSlug}`;

  useEffect(() => {
    if (!issue) return;
    setEditTitle(issue.title);
    setEditDescription(issue.description);
    setEditLabels(issue.labels.map((label) => label.id));
    setEditAssignees(issue.assignees.map((person) => person.id));
    setEditMilestone(issue.milestone?.id ?? "");
    setEditDueDate(issue.dueDate ?? "");
    setEditConfidential(issue.confidential);
  }, [issue]);

  async function refresh() {
    await Promise.all([
      queryClient.invalidateQueries({
        queryKey: ["issue", groupSlug, projectSlug, issueNumber],
      }),
      queryClient.invalidateQueries({
        queryKey: ["issues", groupSlug, projectSlug],
      }),
      queryClient.invalidateQueries({
        queryKey: ["board", groupSlug, projectSlug],
      }),
      queryClient.invalidateQueries({
        queryKey: ["project", groupSlug, projectSlug],
      }),
    ]);
  }

  const update = useMutation({
    mutationFn: () =>
      api.patch<{ issue: Issue }>(`${apiBase}/issues/${issueNumber}`, {
        title: editTitle,
        description: editDescription,
        labelIds: editLabels,
        assigneeIds: editAssignees,
        milestoneId: editMilestone || null,
        dueDate: editDueDate || null,
        confidential: editConfidential,
      }),
    onSuccess: async () => {
      toast.success("Issue updated");
      setEditOpen(false);
      await refresh();
    },
    onError: (error) => toast.error(errorMessage(error)),
  });

  const setState = useMutation({
    mutationFn: (next: "close" | "reopen") =>
      api.post(`${apiBase}/issues/${issueNumber}/${next}`),
    onSuccess: async (_data, next) => {
      toast.success(next === "close" ? "Issue closed" : "Issue reopened");
      await refresh();
    },
    onError: (error) => toast.error(errorMessage(error)),
  });

  const toggleChecklist = useMutation({
    mutationFn: (index: number) =>
      api.post(`${apiBase}/issues/${issueNumber}/checklist/${index}/toggle`),
    onSuccess: async () => {
      await queryClient.invalidateQueries({
        queryKey: ["issue", groupSlug, projectSlug, issueNumber],
      });
    },
    onError: (error) => toast.error(errorMessage(error)),
  });

  const addComment = useMutation({
    mutationFn: () =>
      api.post(`${apiBase}/issues/${issueNumber}/notes`, { body: comment }),
    onSuccess: async () => {
      setComment("");
      setCommentPreview(false);
      await queryClient.invalidateQueries({
        queryKey: ["issue", groupSlug, projectSlug, issueNumber, "notes"],
      });
      toast.success("Comment added");
    },
    onError: (error) => toast.error(errorMessage(error)),
  });

  const deleteNote = useMutation({
    mutationFn: (noteId: string) =>
      api.delete(`${apiBase}/issues/${issueNumber}/notes/${noteId}`),
    onSuccess: async () => {
      await queryClient.invalidateQueries({
        queryKey: ["issue", groupSlug, projectSlug, issueNumber, "notes"],
      });
      toast.success("Comment deleted");
    },
    onError: (error) => toast.error(errorMessage(error)),
  });

  if (issueQuery.isLoading) {
    return <div className="h-96 rounded-xl bg-elevated" />;
  }

  if (issueQuery.error || !issue) {
    return (
      <ErrorState
        title="Issue not found"
        description="It may be confidential, or the link may be wrong."
        action={
          <Button asChild variant="secondary">
            <Link to={`${base}/issues`}>Back to issues</Link>
          </Button>
        }
      />
    );
  }

  const checklist = extractChecklistItems(issue.description);
  const projectMembers = [
    ...new Map(
      (membersQuery.data?.members ?? []).map((member) => [
        member.user.id,
        member.user,
      ])
    ).values(),
  ];
  const canWriteComment = canComment(context.project.role);
  const viewerCanDelete = (authorId: string | null) =>
    canDeleteNote(
      context.project.role,
      Boolean(authorId && me.data?.user.id === authorId)
    );

  async function submitComment(event: FormEvent) {
    event.preventDefault();
    if (!comment.trim()) return;
    addComment.mutate();
  }

  return (
    <div className="grid gap-6 xl:grid-cols-[minmax(0,1.55fr)_minmax(300px,0.6fr)]">
      <div className="min-w-0 space-y-5">
        <div>
          <Link
            to={`${base}/issues`}
            className="inline-flex min-h-9 items-center gap-1.5 text-xs font-medium text-muted hover:text-ink"
          >
            <ArrowLeft className="size-3.5" strokeWidth={1.5} />
            Issues
          </Link>
          <div className="mt-2 flex flex-wrap items-center gap-2">
            <Badge tone={issue.state === "opened" ? "green" : "neutral"}>
              {issue.state === "opened" ? (
                <CircleDot className="size-3" strokeWidth={1.5} />
              ) : (
                <CheckCircle2 className="size-3" strokeWidth={1.5} />
              )}
              {formatWorkState(issue.state)}
            </Badge>
            <span className="font-mono text-xs text-faint">#{issue.iid}</span>
            {issue.confidential ? (
              <Badge tone="red">
                <Lock className="size-3" strokeWidth={1.5} />
                Confidential
              </Badge>
            ) : null}
          </div>
          <h1 className="mt-2 text-balance text-2xl font-medium leading-snug tracking-[-0.02em] text-ink">
            {issue.title}
          </h1>
          <p className="mt-1.5 text-[13px] text-muted">
            Opened by{" "}
            <span className="font-medium text-ink">{issue.author.name}</span>{" "}
            {relativeTime(issue.createdAt)}
            {issue.closedAt ? ` · closed ${relativeTime(issue.closedAt)}` : ""}
          </p>
        </div>

        <div className="rounded-xl border border-line bg-surface shadow-card">
          <div className="border-b border-line px-6 py-3">
            <p className="mono-label">Description</p>
          </div>
          <div className="px-6 py-5">
            {issue.description ? (
              <Markdown>{issue.description}</Markdown>
            ) : (
              <p className="text-sm text-faint">No description provided.</p>
            )}
          </div>
        </div>

        {checklist.length > 0 ? (
          <div className="overflow-hidden rounded-xl border border-line bg-surface shadow-card">
            <div className="flex items-center justify-between border-b border-line px-6 py-3">
              <div className="flex items-center gap-2">
                <ListChecks className="size-4 text-muted" strokeWidth={1.5} />
                <p className="text-[13px] font-medium text-ink">Checklist</p>
              </div>
              <span className="font-mono text-xs tabular-nums text-faint">
                {issue.checklist.completed}/{issue.checklist.total}
              </span>
            </div>
            <div className="h-1 bg-canvas">
              <div
                className="h-full bg-green transition-[width]"
                style={{
                  width: `${issue.checklist.total ? (issue.checklist.completed / issue.checklist.total) * 100 : 0}%`,
                }}
              />
            </div>
            <div className="divide-y divide-line">
              {checklist.map((item) => (
                <label
                  key={item.index}
                  className="flex min-h-11 cursor-pointer items-center gap-3 px-6 py-2.5 hover:bg-canvas/50"
                >
                  <input
                    type="checkbox"
                    checked={item.completed}
                    disabled={!issue.canEdit || toggleChecklist.isPending}
                    onChange={() => toggleChecklist.mutate(item.index)}
                    className="size-4 accent-[var(--accent)]"
                  />
                  <span
                    className={cn(
                      "text-sm leading-5",
                      item.completed && "text-faint line-through"
                    )}
                  >
                    {item.text}
                  </span>
                </label>
              ))}
            </div>
          </div>
        ) : null}

        <section className="space-y-4">
          <div className="flex items-center gap-2">
            <MessageSquare className="size-4 text-muted" strokeWidth={1.5} />
            <h2 className="text-[15px] font-medium text-ink">Comments</h2>
            <span className="font-mono text-xs tabular-nums text-faint">
              {notesQuery.data?.notes.length ?? 0}
            </span>
          </div>

          {(notesQuery.data?.notes.length ?? 0) > 0 ? (
            <div className="space-y-3">
              {(notesQuery.data?.notes ?? []).map((note) => (
                <div
                  key={note.id}
                  className={cn(
                    "rounded-xl border shadow-card",
                    note.system
                      ? "border-line bg-canvas/60"
                      : "border-line bg-surface"
                  )}
                >
                  <div className="flex items-center gap-2.5 border-b border-line px-5 py-2.5">
                    {note.author ? (
                      <Avatar
                        name={note.author.name}
                        src={note.author.image}
                        className="size-7"
                      />
                    ) : (
                      <span className="flex size-7 items-center justify-center rounded-full bg-canvas text-xs text-faint">
                        S
                      </span>
                    )}
                    <span className="text-[13px] font-medium text-ink">
                      {note.author?.name || "System"}
                    </span>
                    <span className="text-xs text-faint">
                      {relativeTime(note.createdAt)}
                    </span>
                    {!note.system && note.author ? (
                      <Button
                        variant="ghost"
                        size="icon"
                        className="ml-auto"
                        aria-label="Delete comment"
                        onClick={() => {
                          void confirm({
                            title: "Delete this comment?",
                            description:
                              "The comment is removed from the issue.",
                            confirmLabel: "Delete comment",
                            tone: "danger",
                          }).then((accepted) => {
                            if (accepted) deleteNote.mutate(note.id);
                          });
                        }}
                        disabled={!viewerCanDelete(note.author.id)}
                      >
                        <Trash2 className="size-4" strokeWidth={1.5} />
                      </Button>
                    ) : null}
                  </div>
                  <div className="px-5 py-4">
                    {note.body ? (
                      <Markdown>{note.body}</Markdown>
                    ) : (
                      <p className="text-xs text-faint">Empty comment</p>
                    )}
                  </div>
                </div>
              ))}
            </div>
          ) : null}

          {canWriteComment ? (
            <form
              onSubmit={submitComment}
              className="overflow-hidden rounded-xl border border-line bg-surface shadow-card"
            >
              <div className="flex items-center justify-between border-b border-line px-5 py-2.5">
                <span className="mono-label">Add a comment</span>
                <div className="flex rounded-lg border border-line bg-elevated p-0.5">
                  <button
                    type="button"
                    onClick={() => setCommentPreview(false)}
                    className={cn(
                      "min-h-8 rounded-md px-3 text-xs font-medium",
                      !commentPreview
                        ? "bg-surface text-ink shadow-card"
                        : "text-muted hover:text-ink"
                    )}
                  >
                    Write
                  </button>
                  <button
                    type="button"
                    onClick={() => setCommentPreview(true)}
                    className={cn(
                      "min-h-8 rounded-md px-3 text-xs font-medium",
                      commentPreview
                        ? "bg-surface text-ink shadow-card"
                        : "text-muted hover:text-ink"
                    )}
                  >
                    Preview
                  </button>
                </div>
              </div>
              {commentPreview ? (
                <div className="min-h-28 px-5 py-4">
                  {comment ? (
                    <Markdown>{comment}</Markdown>
                  ) : (
                    <p className="text-sm text-faint">Nothing to preview.</p>
                  )}
                </div>
              ) : (
                <Textarea
                  value={comment}
                  onChange={(event) => setComment(event.target.value)}
                  rows={3}
                  maxLength={100_000}
                  placeholder="Leave a comment. Markdown is supported."
                  className="min-h-24 rounded-none border-0 bg-transparent px-5 py-3 focus-visible:ring-0"
                />
              )}
              <div className="flex items-center justify-between border-t border-line bg-canvas/40 px-5 py-2.5">
                <span className="text-xs text-faint">
                  Markdown & checklists supported
                </span>
                <Button
                  type="submit"
                  variant="primary"
                  disabled={addComment.isPending || !comment.trim()}
                >
                  {addComment.isPending ? (
                    <Loader2 className="size-4 animate-spin" />
                  ) : (
                    <Send className="size-4" strokeWidth={1.5} />
                  )}
                  Comment
                </Button>
              </div>
            </form>
          ) : null}
        </section>
      </div>

      <aside className="h-fit overflow-hidden rounded-xl border border-line bg-surface shadow-card xl:sticky xl:top-28">
        {issue.canEdit ? (
          <div className="flex gap-2 border-b border-line p-4">
            {issue.state === "opened" ? (
              <Button
                variant="secondary"
                className="flex-1"
                onClick={() => setState.mutate("close")}
                disabled={setState.isPending}
              >
                {setState.isPending ? (
                  <Loader2 className="size-4 animate-spin" />
                ) : (
                  <CheckCircle2 className="size-4" strokeWidth={1.5} />
                )}
                Close issue
              </Button>
            ) : (
              <Button
                variant="secondary"
                className="flex-1"
                onClick={() => setState.mutate("reopen")}
                disabled={setState.isPending}
              >
                <CircleDot className="size-4" strokeWidth={1.5} />
                Reopen issue
              </Button>
            )}
            <Button
              variant="ghost"
              size="icon"
              onClick={() => setEditOpen(true)}
              aria-label="Edit issue"
              title="Edit issue"
            >
              <Pencil className="size-4" strokeWidth={1.5} />
            </Button>
          </div>
        ) : null}

        <SidebarSection title="Labels">
          {issue.labels.length === 0 ? (
            <p className="text-xs text-faint">No labels</p>
          ) : (
            <div className="flex flex-wrap gap-1.5">
              {issue.labels.map((label) => (
                <span
                  key={label.id}
                  className="rounded-md border px-2 py-0.5 text-xs"
                  style={{
                    borderColor: `${label.color}55`,
                    backgroundColor: `${label.color}14`,
                    color: label.color,
                  }}
                >
                  {label.title}
                </span>
              ))}
            </div>
          )}
        </SidebarSection>

        <SidebarSection title="Assignees">
          {issue.assignees.length === 0 ? (
            <p className="text-xs text-faint">Unassigned</p>
          ) : (
            <div className="space-y-2">
              {issue.assignees.map((person) => (
                <div key={person.id} className="flex items-center gap-2.5">
                  <Avatar
                    name={person.name}
                    src={person.image}
                    className="size-6"
                  />
                  <span className="truncate text-[13px] text-ink">
                    {person.name}
                  </span>
                </div>
              ))}
            </div>
          )}
        </SidebarSection>

        <SidebarSection title="Schedule">
          <dl className="space-y-2 text-xs">
            <div className="flex items-center justify-between gap-2">
              <dt className="text-faint">Milestone</dt>
              <dd className="flex items-center gap-1.5 text-ink">
                {issue.milestone ? (
                  <>
                    <Clock className="size-3.5 text-muted" strokeWidth={1.5} />
                    {issue.milestone.title}
                  </>
                ) : (
                  <span className="text-faint">None</span>
                )}
              </dd>
            </div>
            <div className="flex items-center justify-between gap-2">
              <dt className="text-faint">Due date</dt>
              <dd className="flex items-center gap-1.5 text-ink">
                {issue.dueDate ? (
                  <>
                    <Calendar
                      className="size-3.5 text-muted"
                      strokeWidth={1.5}
                    />
                    {shortDate(issue.dueDate)}
                  </>
                ) : (
                  <span className="text-faint">None</span>
                )}
              </dd>
            </div>
          </dl>
        </SidebarSection>

        <SidebarSection title="Details">
          <dl className="space-y-2 text-xs">
            <div className="flex justify-between gap-2">
              <dt className="text-faint">Created</dt>
              <dd className="text-ink">{dateTime(issue.createdAt)}</dd>
            </div>
            <div className="flex justify-between gap-2">
              <dt className="text-faint">Updated</dt>
              <dd className="text-ink">{relativeTime(issue.updatedAt)}</dd>
            </div>
            <div className="flex justify-between gap-2">
              <dt className="text-faint">Reference</dt>
              <dd className="font-mono text-ink">#{issue.iid}</dd>
            </div>
          </dl>
        </SidebarSection>
      </aside>

      <Dialog open={editOpen} onOpenChange={setEditOpen}>
        <DialogContent className="max-w-2xl">
          <DialogHeader>
            <DialogTitle>Edit issue</DialogTitle>
            <DialogDescription>
              Updates appear immediately in the project timeline
            </DialogDescription>
          </DialogHeader>
          <form
            onSubmit={(event) => {
              event.preventDefault();
              update.mutate();
            }}
            className="space-y-4"
          >
            <div className="space-y-1.5">
              <Label htmlFor="edit-title">Title</Label>
              <Input
                id="edit-title"
                value={editTitle}
                onChange={(event) => setEditTitle(event.target.value)}
                required
              />
            </div>
            <div className="space-y-1.5">
              <Label htmlFor="edit-description">Description</Label>
              <Textarea
                id="edit-description"
                value={editDescription}
                onChange={(event) => setEditDescription(event.target.value)}
                rows={6}
              />
            </div>
            <div className="grid gap-4 sm:grid-cols-2">
              <div className="space-y-1.5">
                <Label htmlFor="edit-milestone">Milestone</Label>
                <Select
                  id="edit-milestone"
                  value={editMilestone}
                  onChange={(event) => setEditMilestone(event.target.value)}
                >
                  <option value="">None</option>
                  {(milestonesQuery.data?.milestones ?? []).map((milestone) => (
                    <option key={milestone.id} value={milestone.id}>
                      {milestone.title}
                    </option>
                  ))}
                </Select>
              </div>
              <div className="space-y-1.5">
                <Label htmlFor="edit-due">Due date</Label>
                <Input
                  id="edit-due"
                  type="date"
                  value={editDueDate}
                  onChange={(event) => setEditDueDate(event.target.value)}
                />
              </div>
            </div>
            <div className="space-y-2">
              <Label>Labels</Label>
              <div className="flex flex-wrap gap-2">
                {(labelsQuery.data?.labels ?? []).map((label) => {
                  const selected = editLabels.includes(label.id);
                  return (
                    <button
                      key={label.id}
                      type="button"
                      onClick={() =>
                        setEditLabels((current) =>
                          selected
                            ? current.filter((id) => id !== label.id)
                            : [...current, label.id]
                        )
                      }
                      className={cn(
                        "min-h-9 rounded-lg border px-3 text-xs font-medium transition-colors",
                        selected
                          ? "border-accent bg-accent-soft text-accent-strong"
                          : "border-line text-muted hover:text-ink"
                      )}
                    >
                      {label.title}
                    </button>
                  );
                })}
              </div>
            </div>
            <div className="space-y-2">
              <Label>Assignees</Label>
              <div className="max-h-36 space-y-1 overflow-y-auto rounded-xl border border-line p-2">
                {projectMembers.map((member) => {
                  const selected = editAssignees.includes(member.id);
                  return (
                    <label
                      key={member.id}
                      className="flex min-h-10 cursor-pointer items-center gap-2.5 rounded-lg px-2 text-sm hover:bg-canvas"
                    >
                      <input
                        type="checkbox"
                        checked={selected}
                        onChange={() =>
                          setEditAssignees((current) =>
                            selected
                              ? current.filter((id) => id !== member.id)
                              : [...current, member.id]
                          )
                        }
                        className="size-4 accent-[var(--accent)]"
                      />
                      {member.name}
                    </label>
                  );
                })}
              </div>
            </div>
            <label className="flex min-h-10 cursor-pointer items-center gap-2.5 text-sm text-muted">
              <input
                type="checkbox"
                checked={editConfidential}
                onChange={(event) => setEditConfidential(event.target.checked)}
                className="size-4 accent-[var(--accent)]"
              />
              Confidential
            </label>
            <DialogFooter>
              <Button
                type="button"
                variant="ghost"
                onClick={() => setEditOpen(false)}
              >
                Cancel
              </Button>
              <Button
                type="submit"
                variant="primary"
                disabled={update.isPending}
              >
                {update.isPending ? (
                  <Loader2 className="size-4 animate-spin" />
                ) : null}
                Save changes
              </Button>
            </DialogFooter>
          </form>
        </DialogContent>
      </Dialog>
    </div>
  );
}
