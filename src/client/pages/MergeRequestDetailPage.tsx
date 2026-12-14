import { useMutation, useQueryClient } from "@tanstack/react-query";
import {
  AlertTriangle,
  ArrowLeft,
  ArrowRight,
  CheckCircle2,
  CircleDot,
  Clock,
  Copy,
  FileDiff,
  GitBranch,
  GitCommit,
  GitMerge,
  Loader2,
  MessageSquare,
  MoreHorizontal,
  Pencil,
  Send,
  Terminal,
  Trash2,
  Users,
  XCircle,
} from "lucide-react";
import { useState, type FormEvent } from "react";
import {
  Link,
  useNavigate,
  useParams,
  useSearchParams,
} from "react-router-dom";
import { toast } from "sonner";
import { useConfirm } from "@/components/ConfirmDialog";
import { DiffBrowser } from "@/components/DiffBrowser";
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
import {
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuItem,
  DropdownMenuSeparator,
  DropdownMenuTrigger,
} from "@/components/ui/dropdown-menu";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { Select } from "@/components/ui/select";
import { Textarea } from "@/components/ui/textarea";
import { ApiError, api, errorMessage, qs } from "@/lib/api";
import { useAppName } from "@/lib/meta";
import {
  useMe,
  useMergeRequest,
  useMergeRequestCommits,
  useMergeRequestDiff,
  useMergeRequestNotes,
  useMilestones,
  useProjectMembers,
  useRepository,
} from "@/lib/queries";
import type {
  MergeRequest,
  MergeRequestPatchResponse,
  MergeRequestResponse,
} from "@/lib/types";
import { canComment, canDeleteNote } from "@shared/permissions";
import { shellQuote } from "@shared/shell";
import { cn, copyText, dateTime, relativeTime } from "@/lib/utils";
import { useProjectContext } from "./ProjectLayout";

type Tab = "overview" | "commits" | "changes";
type MergeStrategy = "merge_commit" | "fast_forward";

const detectionLabels: Record<MergeRequest["mergeDetection"], string | null> = {
  none: null,
  fast_forward: "Fast-forward merge",
  merge_commit: "Merge commit",
  heuristic: "Auto-detected merge",
  manual: "Marked merged manually",
};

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

function StateBadge({ mr }: { mr: MergeRequest }) {
  if (mr.state === "merged") {
    return (
      <Badge tone="accent">
        <GitMerge className="size-3" strokeWidth={1.5} />
        Merged
      </Badge>
    );
  }
  if (mr.state === "closed") {
    return (
      <Badge tone="red">
        <XCircle className="size-3" strokeWidth={1.5} />
        Closed
      </Badge>
    );
  }
  return (
    <Badge tone="green">
      <CircleDot className="size-3" strokeWidth={1.5} />
      Open
    </Badge>
  );
}

function reviewerTone(state: string): "green" | "red" | "neutral" {
  if (state === "approved") return "green";
  if (state === "changes_requested") return "red";
  return "neutral";
}

function reviewerLabel(state: string): string {
  if (state === "approved") return "Approved";
  if (state === "changes_requested") return "Changes requested";
  return "Pending";
}

function extractConflicts(error: unknown): string[] {
  if (
    error instanceof ApiError &&
    error.details &&
    typeof error.details === "object" &&
    "conflicts" in error.details &&
    Array.isArray((error.details as { conflicts?: unknown }).conflicts)
  ) {
    return (error.details as { conflicts: unknown[] }).conflicts.filter(
      (item): item is string => typeof item === "string"
    );
  }
  return [];
}

export function MergeRequestDetailPage() {
  const confirm = useConfirm();
  const navigate = useNavigate();
  const { groupSlug = "", projectSlug = "", iid = "" } = useParams();
  const iidNumber = Number(iid);
  const context = useProjectContext();
  const me = useMe();
  const appName = useAppName();
  const queryClient = useQueryClient();
  const [searchParams, setSearchParams] = useSearchParams();
  const rawTab = searchParams.get("tab");
  const tab: Tab =
    rawTab === "commits" || rawTab === "changes" ? rawTab : "overview";
  const base = `/groups/${groupSlug}/${projectSlug}`;
  const apiBase = `/groups/${groupSlug}/projects/${projectSlug}`;

  const mrQuery = useMergeRequest(groupSlug, projectSlug, iidNumber);
  const mr = mrQuery.data?.mergeRequest;
  const notesQuery = useMergeRequestNotes(groupSlug, projectSlug, iidNumber);
  const canLoadGit = Boolean(
    mr && context.canReadGit && context.project.provisioningState === "ready"
  );
  const diffQuery = useMergeRequestDiff(
    groupSlug,
    projectSlug,
    iidNumber,
    canLoadGit
  );
  const commitsQuery = useMergeRequestCommits(
    groupSlug,
    projectSlug,
    iidNumber,
    canLoadGit
  );
  const repository = useRepository(groupSlug, projectSlug);
  const milestones = useMilestones(groupSlug, projectSlug);
  const members = useProjectMembers(groupSlug, projectSlug);

  const files = diffQuery.data?.files ?? [];

  const [comment, setComment] = useState("");
  const [commentPreview, setCommentPreview] = useState(false);
  const [editOpen, setEditOpen] = useState(false);
  const [cliOpen, setCliOpen] = useState(false);
  const [editTitle, setEditTitle] = useState("");
  const [editDescription, setEditDescription] = useState("");
  const [editTarget, setEditTarget] = useState("");
  const [editReviewers, setEditReviewers] = useState<string[]>([]);
  const [editAssignees, setEditAssignees] = useState<string[]>([]);
  const [editMilestone, setEditMilestone] = useState("");
  const [editDraft, setEditDraft] = useState(false);

  const [mergeStrategy, setMergeStrategy] =
    useState<MergeStrategy>("merge_commit");
  const [deleteSourceAfterMerge, setDeleteSourceAfterMerge] = useState(false);
  const [mergeConflicts, setMergeConflicts] = useState<string[]>([]);

  async function refreshReview() {
    await Promise.all([
      queryClient.invalidateQueries({
        queryKey: ["merge_request", groupSlug, projectSlug, iidNumber],
      }),
      queryClient.invalidateQueries({
        queryKey: ["merge_requests", groupSlug, projectSlug],
      }),
      queryClient.invalidateQueries({
        queryKey: ["repository", groupSlug, projectSlug],
      }),
      queryClient.invalidateQueries({
        queryKey: ["project", groupSlug, projectSlug],
      }),
      queryClient.invalidateQueries({ queryKey: ["dashboard"] }),
    ]);
  }

  const review = useMutation({
    mutationFn: (state: "approved" | "changes_requested") =>
      api.post<MergeRequestResponse>(
        `${apiBase}/merge_requests/${iidNumber}/review`,
        { state }
      ),
    onSuccess: async (_response, state) => {
      toast.success(
        state === "approved" ? "Review approved" : "Changes requested"
      );
      await refreshReview();
    },
    onError: (error) => toast.error(errorMessage(error)),
  });

  const setState = useMutation({
    mutationFn: (next: "close" | "reopen") =>
      api.post<MergeRequestResponse>(
        `${apiBase}/merge_requests/${iidNumber}/${next}`
      ),
    onSuccess: async (_response, next) => {
      toast.success(
        next === "close" ? "Merge request closed" : "Merge request reopened"
      );
      await refreshReview();
    },
    onError: (error) => toast.error(errorMessage(error)),
  });

  const mergeNow = useMutation({
    mutationFn: () =>
      api.post<MergeRequestResponse>(
        `${apiBase}/merge_requests/${iidNumber}/merge`,
        {
          strategy: mergeStrategy,
          deleteSourceBranch: deleteSourceAfterMerge,
        }
      ),
    onSuccess: async (response) => {
      setMergeConflicts([]);
      toast.success(
        response.sourceBranchDeleted
          ? "Merged and deleted source branch"
          : "Merge request merged"
      );
      await refreshReview();
    },
    onError: (error) => {
      const conflicts = extractConflicts(error);
      setMergeConflicts(conflicts);
      toast.error(errorMessage(error));
    },
  });

  const markReady = useMutation({
    mutationFn: () =>
      api.patch<MergeRequestResponse>(
        `${apiBase}/merge_requests/${iidNumber}`,
        { draft: false }
      ),
    onSuccess: async () => {
      toast.success("Marked as ready for review");
      await refreshReview();
    },
    onError: (error) => toast.error(errorMessage(error)),
  });

  const markMerged = useMutation({
    mutationFn: () =>
      api.post<MergeRequestResponse>(
        `${apiBase}/merge_requests/${iidNumber}/mark_merged`
      ),
    onSuccess: async () => {
      toast.success("Marked as merged");
      await refreshReview();
    },
    onError: (error) => toast.error(errorMessage(error)),
  });

  const deleteMr = useMutation({
    mutationFn: () => api.delete(`${apiBase}/merge_requests/${iidNumber}`),
    onSuccess: async () => {
      toast.success("Merge request deleted");
      await Promise.all([
        queryClient.invalidateQueries({
          queryKey: ["merge_requests", groupSlug, projectSlug],
        }),
        queryClient.invalidateQueries({
          queryKey: ["project", groupSlug, projectSlug],
        }),
        queryClient.invalidateQueries({ queryKey: ["dashboard"] }),
      ]);
      navigate(`${base}/merge_requests`, { replace: true });
    },
    onError: (error) => toast.error(errorMessage(error)),
  });

  const deleteSourceBranch = useMutation({
    mutationFn: (branchName: string) =>
      api.delete(`${apiBase}/repository/branches${qs({ name: branchName })}`),
    onSuccess: async (_data, branchName) => {
      toast.success(`Branch "${branchName}" deleted`);
      await refreshReview();
    },
    onError: (error) => toast.error(errorMessage(error)),
  });

  const addComment = useMutation({
    mutationFn: () =>
      api.post(`${apiBase}/merge_requests/${iidNumber}/notes`, {
        body: comment,
      }),
    onSuccess: async () => {
      setComment("");
      setCommentPreview(false);
      await queryClient.invalidateQueries({
        queryKey: ["merge_request", groupSlug, projectSlug, iidNumber, "notes"],
      });
      toast.success("Comment added");
    },
    onError: (error) => toast.error(errorMessage(error)),
  });

  const deleteNote = useMutation({
    mutationFn: (noteId: string) =>
      api.delete(`${apiBase}/merge_requests/${iidNumber}/notes/${noteId}`),
    onSuccess: async () => {
      await queryClient.invalidateQueries({
        queryKey: ["merge_request", groupSlug, projectSlug, iidNumber, "notes"],
      });
      toast.success("Comment deleted");
    },
    onError: (error) => toast.error(errorMessage(error)),
  });

  const update = useMutation({
    mutationFn: () =>
      api.patch<MergeRequestResponse>(
        `${apiBase}/merge_requests/${iidNumber}`,
        {
          title: editTitle,
          description: editDescription,
          targetBranch: editTarget,
          reviewerIds: editReviewers,
          assigneeIds: editAssignees,
          milestoneId: editMilestone || null,
          draft: editDraft,
        }
      ),
    onSuccess: async () => {
      toast.success("Merge request updated");
      setEditOpen(false);
      await refreshReview();
    },
    onError: (error) => toast.error(errorMessage(error)),
  });

  function setTab(next: Tab) {
    if (next === "overview") setSearchParams({});
    else setSearchParams({ tab: next });
  }

  function openEdit() {
    if (!mr) return;
    setEditTitle(mr.title);
    setEditDescription(mr.description);
    setEditTarget(mr.targetBranch);
    setEditReviewers(mr.reviewers.map((reviewer) => reviewer.id));
    setEditAssignees(mr.assignees.map((person) => person.id));
    setEditMilestone(mr.milestone?.id ?? "");
    setEditDraft(mr.draft);
    setEditOpen(true);
  }

  if (mrQuery.isLoading) {
    return <div className="h-96 rounded-xl bg-elevated" />;
  }

  if (mrQuery.error || !mr) {
    return (
      <ErrorState
        title="Merge request not found"
        description="The link may be wrong, or you may not have access."
        action={
          <Button asChild variant="secondary">
            <Link to={`${base}/merge_requests`}>Back to merge requests</Link>
          </Button>
        }
      />
    );
  }

  const viewerReview = mr.reviewers.find(
    (reviewer) => reviewer.id === me.data?.user.id
  );
  const reviewPendingFromViewer =
    mr.state === "opened" && mr.canReview && viewerReview?.state !== "approved";
  const canWriteComment = canComment(context.project.role);
  const hasSecondaryActions = Boolean(
    mr.canEdit || mr.canMarkMerged || mr.canDelete
  );
  const mergeCommands = [
    "git fetch origin",
    `git switch -- ${shellQuote(mr.targetBranch)}`,
    `git merge --no-ff -- ${shellQuote(`origin/${mr.sourceBranch}`)}`,
    `git push origin -- ${shellQuote(mr.targetBranch)}`,
  ].join("\n");

  const diffViewRef =
    mr.state === "merged"
      ? (mr.mergeCommitSha ?? mr.headSha ?? undefined)
      : (mr.headSha ?? mr.sourceBranch);

  return (
    <div className="space-y-5">
      <div className="flex flex-col justify-between gap-4 sm:flex-row sm:items-start">
        <div className="min-w-0">
          <Link
            to={`${base}/merge_requests`}
            className="inline-flex min-h-9 items-center gap-1.5 text-xs font-medium text-muted hover:text-ink"
          >
            <ArrowLeft className="size-3.5" strokeWidth={1.5} />
            Merge requests
          </Link>
          <div className="mt-2 flex flex-wrap items-center gap-2">
            <StateBadge mr={mr} />
            <span className="font-mono text-xs text-faint">!{mr.iid}</span>
            {mr.draft ? <Badge tone="neutral">Draft</Badge> : null}
            {detectionLabels[mr.mergeDetection] ? (
              <Badge tone="outline">{detectionLabels[mr.mergeDetection]}</Badge>
            ) : null}
            {!mr.sourceBranchExists && mr.state === "opened" ? (
              <Badge tone="red">Source branch deleted</Badge>
            ) : null}
          </div>
          <h1 className="mt-2 text-balance text-2xl font-medium leading-snug tracking-[-0.02em] text-ink">
            {mr.title}
          </h1>
          <div className="mt-2 flex flex-wrap items-center gap-x-3 gap-y-1.5 text-[13px] text-muted">
            <span className="flex items-center gap-1.5">
              <Avatar
                name={mr.author.name}
                src={mr.author.image}
                className="size-5 text-[10px]"
              />
              <span className="font-medium text-ink">{mr.author.name}</span>
            </span>
            <span>{mr.state === "merged" ? "merged" : "wants to merge"}</span>
            <span className="inline-flex items-center gap-1.5 rounded-md border border-line bg-surface px-2.5 py-0.5 font-mono text-xs text-ink">
              <GitBranch className="size-3.5 text-faint" strokeWidth={1.5} />
              {mr.sourceBranch}
              <ArrowRight className="size-3.5 text-faint" strokeWidth={1.5} />
              {mr.targetBranch}
            </span>
            <span>opened {relativeTime(mr.createdAt)}</span>
          </div>
        </div>

        {hasSecondaryActions ? (
          <div className="flex shrink-0 items-center gap-2">
            {mr.canEdit ? (
              <Button variant="secondary" onClick={openEdit}>
                <Pencil className="size-4" strokeWidth={1.5} />
                Edit
              </Button>
            ) : null}
            <DropdownMenu>
              <DropdownMenuTrigger asChild>
                <Button
                  variant="secondary"
                  size="icon"
                  aria-label="Merge request actions"
                  title="More actions"
                >
                  <MoreHorizontal className="size-4" strokeWidth={1.5} />
                </Button>
              </DropdownMenuTrigger>
              <DropdownMenuContent align="end">
                {mr.state === "opened" ? (
                  <DropdownMenuItem onSelect={() => setCliOpen(true)}>
                    <Terminal className="size-4" strokeWidth={1.5} />
                    Command line instructions
                  </DropdownMenuItem>
                ) : null}
                {mr.canMarkMerged ? (
                  <DropdownMenuItem
                    disabled={markMerged.isPending}
                    onSelect={() => {
                      void confirm({
                        title: "Mark this merge request as merged?",
                        description:
                          "Use this if you already merged and pushed this branch from the command line.",
                        confirmLabel: "Mark merged",
                      }).then((accepted) => {
                        if (accepted) markMerged.mutate();
                      });
                    }}
                  >
                    <GitMerge className="size-4" strokeWidth={1.5} />
                    Mark as merged
                  </DropdownMenuItem>
                ) : null}
                {mr.canEdit && mr.state === "opened" ? (
                  <DropdownMenuItem
                    disabled={setState.isPending}
                    onSelect={() => setState.mutate("close")}
                  >
                    <XCircle className="size-4" strokeWidth={1.5} />
                    Close merge request
                  </DropdownMenuItem>
                ) : null}
                {mr.canEdit && mr.state === "closed" ? (
                  <DropdownMenuItem
                    disabled={setState.isPending}
                    onSelect={() => setState.mutate("reopen")}
                  >
                    <CircleDot className="size-4" strokeWidth={1.5} />
                    Reopen merge request
                  </DropdownMenuItem>
                ) : null}
                {mr.canDelete ? (
                  <>
                    <DropdownMenuSeparator />
                    <DropdownMenuItem
                      disabled={deleteMr.isPending}
                      className="text-red data-[highlighted]:bg-red-soft"
                      onSelect={() => {
                        void confirm({
                          title: `Delete merge request !${mr.iid}?`,
                          description:
                            "This permanently removes the merge request and its discussion. Git branches and commits are untouched.",
                          confirmLabel: "Delete merge request",
                          tone: "danger",
                        }).then((accepted) => {
                          if (accepted) deleteMr.mutate();
                        });
                      }}
                    >
                      <Trash2 className="size-4" strokeWidth={1.5} />
                      Delete merge request
                    </DropdownMenuItem>
                  </>
                ) : null}
              </DropdownMenuContent>
            </DropdownMenu>
          </div>
        ) : null}
      </div>

      <div className="flex gap-1 border-b border-line">
        {(
          [
            ["overview", "Overview", MessageSquare],
            ["commits", "Commits", GitCommit],
            ["changes", "Changes", FileDiff],
          ] as const
        ).map(([value, label, Icon]) => (
          <button
            key={value}
            type="button"
            onClick={() => setTab(value)}
            className={cn(
              "relative flex h-11 items-center gap-2 px-3.5 text-sm font-medium text-muted transition-colors hover:text-ink",
              tab === value &&
                "text-ink after:absolute after:inset-x-2 after:bottom-0 after:h-0.5 after:rounded-full after:bg-accent"
            )}
          >
            <Icon className="size-4" strokeWidth={1.5} />
            {label}
            {value === "commits" && commitsQuery.data ? (
              <span className="font-mono text-xs tabular-nums text-faint">
                {commitsQuery.data.commits.length}
              </span>
            ) : null}
            {value === "changes" && diffQuery.data ? (
              <span className="font-mono text-xs tabular-nums text-faint">
                {diffQuery.data.files.length}
              </span>
            ) : null}
          </button>
        ))}
      </div>

      <div className="grid gap-6 xl:grid-cols-[minmax(0,1.55fr)_minmax(310px,0.65fr)]">
        <div className="min-w-0 space-y-5">
          {tab === "overview" ? (
            <>
              <div className="rounded-xl border border-line bg-surface shadow-card">
                <div className="border-b border-line px-6 py-3">
                  <p className="mono-label">Description</p>
                </div>
                <div className="px-6 py-5">
                  {mr.description ? (
                    <Markdown>{mr.description}</Markdown>
                  ) : (
                    <p className="text-sm text-faint">
                      No description provided.
                    </p>
                  )}
                </div>
              </div>

              {mr.state === "opened" ? (
                <div className="overflow-hidden rounded-xl border border-line bg-surface shadow-card">
                  <div className="flex flex-wrap items-center justify-between gap-3 border-b border-line px-6 py-4">
                    <div className="flex items-center gap-3">
                      <span
                        className={cn(
                          "flex size-9 shrink-0 items-center justify-center rounded-xl border",
                          mr.draft
                            ? "border-line bg-canvas text-muted"
                            : mergeConflicts.length > 0
                              ? "border-red/30 bg-red-soft text-red"
                              : "border-green/30 bg-green-soft text-green"
                        )}
                      >
                        {mergeConflicts.length > 0 ? (
                          <AlertTriangle className="size-4" strokeWidth={1.5} />
                        ) : (
                          <GitMerge className="size-4" strokeWidth={1.5} />
                        )}
                      </span>
                      <div>
                        <p className="text-sm font-medium text-ink">
                          {mr.draft
                            ? "Draft merge request"
                            : mergeConflicts.length > 0
                              ? "Merge conflicts detected"
                              : `Ready to merge into ${mr.targetBranch}`}
                        </p>
                        <p className="mt-0.5 text-xs text-muted">
                          {mr.draft
                            ? "Mark as ready for review before merging."
                            : diffQuery.data
                              ? `${commitsQuery.data?.commits.length ?? 0} commit${(commitsQuery.data?.commits.length ?? 0) === 1 ? "" : "s"} · ${diffQuery.data.files.length} changed file${diffQuery.data.files.length === 1 ? "" : "s"} · ${mr.approvalCount} approval${mr.approvalCount === 1 ? "" : "s"}`
                              : `${mr.approvalCount} approval${mr.approvalCount === 1 ? "" : "s"} on current head`}
                        </p>
                      </div>
                    </div>

                    <div className="flex items-center gap-1.5">
                      {diffQuery.data && diffQuery.data.files.length > 0 ? (
                        <Button
                          type="button"
                          variant="ghost"
                          onClick={() => setTab("changes")}
                        >
                          <FileDiff className="size-4" strokeWidth={1.5} />
                          View changes
                        </Button>
                      ) : null}
                      <Button
                        type="button"
                        variant="ghost"
                        onClick={() => setCliOpen(true)}
                      >
                        <Terminal className="size-4" strokeWidth={1.5} />
                        CLI
                      </Button>
                    </div>
                  </div>

                  {mergeConflicts.length > 0 ? (
                    <div className="border-b border-line bg-red-soft/60 px-6 py-3.5">
                      <p className="text-xs font-medium text-red">
                        Resolve conflicts in these files locally and push:
                      </p>
                      <ul className="mt-1.5 space-y-1 font-mono text-xs text-red">
                        {mergeConflicts.map((filePath) => (
                          <li key={filePath}>{filePath}</li>
                        ))}
                      </ul>
                    </div>
                  ) : null}

                  <div className="space-y-3 px-6 py-4">
                    {mr.draft ? (
                      mr.canEdit ? (
                        <Button
                          type="button"
                          variant="secondary"
                          disabled={markReady.isPending}
                          onClick={() => markReady.mutate()}
                        >
                          {markReady.isPending ? (
                            <Loader2 className="size-4 animate-spin" />
                          ) : (
                            <CheckCircle2
                              className="size-4"
                              strokeWidth={1.5}
                            />
                          )}
                          Mark as ready
                        </Button>
                      ) : (
                        <p className="text-xs text-muted">
                          Only the author or a maintainer can mark this draft as
                          ready.
                        </p>
                      )
                    ) : mr.canMerge ? (
                      <div className="space-y-3">
                        <div className="flex flex-wrap items-center gap-2.5">
                          <Button
                            type="button"
                            variant={
                              reviewPendingFromViewer ? "secondary" : "primary"
                            }
                            disabled={mergeNow.isPending}
                            onClick={() => mergeNow.mutate()}
                          >
                            {mergeNow.isPending ? (
                              <Loader2 className="size-4 animate-spin" />
                            ) : (
                              <GitMerge className="size-4" strokeWidth={1.5} />
                            )}
                            {mergeStrategy === "fast_forward"
                              ? "Fast-forward merge"
                              : "Merge changes"}
                          </Button>
                          <Select
                            value={mergeStrategy}
                            onChange={(event) =>
                              setMergeStrategy(
                                event.target.value as MergeStrategy
                              )
                            }
                            aria-label="Merge strategy"
                            wrapperClassName="w-52"
                            className="text-xs"
                          >
                            <option value="merge_commit">
                              Create a merge commit
                            </option>
                            <option value="fast_forward">
                              Fast-forward merge
                            </option>
                          </Select>
                        </div>
                        {mr.canDeleteSourceBranch ? (
                          <label className="flex min-h-9 cursor-pointer items-center gap-2.5 text-xs text-muted">
                            <input
                              type="checkbox"
                              checked={deleteSourceAfterMerge}
                              onChange={(event) =>
                                setDeleteSourceAfterMerge(event.target.checked)
                              }
                              className="size-4 accent-[var(--accent)]"
                            />
                            Delete source branch{" "}
                            <code className="font-mono text-ink">
                              {mr.sourceBranch}
                            </code>{" "}
                            after merge
                          </label>
                        ) : null}
                      </div>
                    ) : (
                      <p className="text-xs text-muted">
                        Maintainer access is required to merge from the browser.
                      </p>
                    )}
                  </div>
                </div>
              ) : mr.state === "merged" ? (
                <div className="flex flex-wrap items-center justify-between gap-3 rounded-xl border border-accent/25 bg-accent-soft/50 px-6 py-4">
                  <div className="flex items-start gap-3">
                    <span className="mt-0.5 flex size-9 shrink-0 items-center justify-center rounded-xl border border-accent/30 bg-surface text-accent">
                      <GitMerge className="size-4" strokeWidth={1.5} />
                    </span>
                    <div>
                      <p className="text-sm font-medium text-ink">
                        Merged into{" "}
                        <code className="font-mono">{mr.targetBranch}</code>
                      </p>
                      <p className="mt-0.5 text-xs text-muted">
                        {detectionLabels[mr.mergeDetection] ?? "Merged"} ·{" "}
                        {relativeTime(mr.mergedAt)}
                        {mr.mergeCommitSha ? (
                          <>
                            {" "}
                            ·{" "}
                            <Link
                              to={`${base}/repository/commits/${mr.mergeCommitSha}`}
                              className="font-mono text-accent hover:underline"
                            >
                              {mr.mergeCommitSha.slice(0, 8)}
                            </Link>
                          </>
                        ) : null}
                      </p>
                    </div>
                  </div>
                  <div className="flex flex-wrap items-center gap-2">
                    <Button
                      type="button"
                      variant="secondary"
                      onClick={() => setTab("changes")}
                    >
                      <FileDiff className="size-4" strokeWidth={1.5} />
                      View changes
                    </Button>
                    {mr.canDeleteSourceBranch ? (
                      <Button
                        type="button"
                        variant="secondary"
                        disabled={deleteSourceBranch.isPending}
                        onClick={() => {
                          void confirm({
                            title: `Delete branch "${mr.sourceBranch}"?`,
                            description:
                              "This removes the merged source branch from the repository.",
                            confirmLabel: "Delete branch",
                            tone: "danger",
                          }).then((accepted) => {
                            if (accepted) {
                              deleteSourceBranch.mutate(mr.sourceBranch);
                            }
                          });
                        }}
                      >
                        {deleteSourceBranch.isPending ? (
                          <Loader2 className="size-4 animate-spin" />
                        ) : (
                          <Trash2 className="size-4" strokeWidth={1.5} />
                        )}
                        Delete branch
                      </Button>
                    ) : null}
                  </div>
                </div>
              ) : null}

              <section className="space-y-4">
                <div className="flex items-center gap-2">
                  <MessageSquare
                    className="size-4 text-muted"
                    strokeWidth={1.5}
                  />
                  <h2 className="text-[15px] font-medium text-ink">
                    Discussion
                  </h2>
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
                              disabled={
                                !canDeleteNote(
                                  context.project.role,
                                  me.data?.user.id === note.author.id
                                )
                              }
                              onClick={() => {
                                void confirm({
                                  title: "Delete this comment?",
                                  description:
                                    "The comment is removed from the merge request.",
                                  confirmLabel: "Delete comment",
                                  tone: "danger",
                                }).then((accepted) => {
                                  if (accepted) deleteNote.mutate(note.id);
                                });
                              }}
                            >
                              <Trash2 className="size-4" strokeWidth={1.5} />
                            </Button>
                          ) : null}
                        </div>
                        <div className="px-5 py-4">
                          <Markdown>{note.body}</Markdown>
                        </div>
                      </div>
                    ))}
                  </div>
                ) : null}

                {canWriteComment ? (
                  <form
                    onSubmit={(event: FormEvent) => {
                      event.preventDefault();
                      if (comment.trim()) addComment.mutate();
                    }}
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
                      <div className="min-h-24 px-5 py-4">
                        {comment ? (
                          <Markdown>{comment}</Markdown>
                        ) : (
                          <p className="text-sm text-faint">
                            Nothing to preview.
                          </p>
                        )}
                      </div>
                    ) : (
                      <Textarea
                        value={comment}
                        onChange={(event) => setComment(event.target.value)}
                        rows={3}
                        maxLength={100_000}
                        placeholder="Discuss the change. Markdown is supported."
                        className="min-h-24 rounded-none border-0 bg-transparent px-5 py-3 focus-visible:ring-0"
                      />
                    )}
                    <div className="flex items-center justify-between border-t border-line bg-canvas/40 px-5 py-2.5">
                      <span className="text-xs text-faint">
                        Markdown & task lists supported
                      </span>
                      <Button
                        type="submit"
                        variant="secondary"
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
            </>
          ) : null}

          {tab === "commits" ? (
            <div className="overflow-hidden rounded-xl border border-line bg-surface shadow-card">
              {commitsQuery.isLoading ? (
                <div className="divide-y divide-line">
                  {[1, 2, 3].map((key) => (
                    <div key={key} className="h-16 bg-elevated/60" />
                  ))}
                </div>
              ) : commitsQuery.error ? (
                <p className="px-6 py-16 text-center text-sm text-muted">
                  Could not load commits.
                </p>
              ) : (commitsQuery.data?.commits.length ?? 0) === 0 ? (
                <div className="px-6 py-16 text-center">
                  <GitCommit
                    className="mx-auto size-5 text-faint"
                    strokeWidth={1.5}
                  />
                  <p className="mt-3 text-sm font-medium text-ink">
                    No commits ahead
                  </p>
                  <p className="mt-1 text-[13px] text-muted">
                    Push the source branch to see commits here.
                  </p>
                </div>
              ) : (
                <div className="divide-y divide-line">
                  {commitsQuery.data?.commits.map((commit) => (
                    <div
                      key={commit.hash}
                      className="flex items-center gap-3.5 px-5 py-3.5"
                    >
                      <GitCommit
                        className="size-4 shrink-0 text-faint"
                        strokeWidth={1.5}
                      />
                      <div className="min-w-0 flex-1">
                        <Link
                          to={`${base}/repository/commits/${commit.hash}`}
                          className="line-clamp-1 text-sm font-medium text-ink hover:text-accent"
                        >
                          {commit.message.split("\n")[0]}
                        </Link>
                        <p className="mt-0.5 text-xs text-faint">
                          {commit.author.name} ·{" "}
                          {relativeTime(commit.committedAt)}
                        </p>
                      </div>
                      <Link
                        to={`${base}/repository/commits/${commit.hash}`}
                        className="inline-flex min-h-9 shrink-0 items-center rounded-md border border-line bg-canvas px-2.5 font-mono text-xs text-muted hover:text-ink"
                      >
                        {commit.hash.slice(0, 8)}
                      </Link>
                    </div>
                  ))}
                </div>
              )}
            </div>
          ) : null}

          {tab === "changes" ? (
            <DiffBrowser
              files={files}
              isLoading={diffQuery.isLoading}
              error={diffQuery.error}
              errorTitle="Could not compute the diff"
              errorDescription="The source branch may have been deleted or not synced yet."
              emptyTitle="No changed files"
              emptyDescription="The source branch matches its merge base."
              truncated={diffQuery.data?.truncated}
              baseOutdated={diffQuery.data?.baseOutdated}
              viewFileRef={diffViewRef}
              projectBasePath={base}
              patchQueryKey={(file) => [
                "merge_request",
                groupSlug,
                projectSlug,
                iidNumber,
                "patch",
                file.path,
                file.oldPath,
              ]}
              fetchPatch={(file) =>
                api.get<MergeRequestPatchResponse>(
                  `${apiBase}/merge_requests/${iidNumber}/diff/file${qs({
                    path: file.path,
                    oldPath:
                      file.oldPath && file.oldPath !== file.path
                        ? file.oldPath
                        : undefined,
                  })}`
                )
              }
            />
          ) : null}
        </div>

        <aside className="h-fit space-y-4 xl:sticky xl:top-28">
          <div className="overflow-hidden rounded-xl border border-line bg-surface shadow-card">
            {mr.state === "opened" && mr.canReview ? (
              <div className="space-y-3 border-b border-line p-4">
                <div className="flex gap-2">
                  <Button
                    variant={
                      viewerReview?.state === "approved"
                        ? "secondary"
                        : "primary"
                    }
                    className="flex-1"
                    disabled={review.isPending}
                    onClick={() => review.mutate("approved")}
                  >
                    {review.isPending ? (
                      <Loader2 className="size-4 animate-spin" />
                    ) : (
                      <CheckCircle2 className="size-4" strokeWidth={1.5} />
                    )}
                    {viewerReview?.state === "approved"
                      ? "Approved"
                      : "Approve"}
                  </Button>
                  <Button
                    variant={
                      viewerReview?.state === "changes_requested"
                        ? "danger"
                        : "secondary"
                    }
                    className="flex-1"
                    disabled={review.isPending}
                    onClick={() => review.mutate("changes_requested")}
                  >
                    <XCircle className="size-4" strokeWidth={1.5} />
                    Request changes
                  </Button>
                </div>
                <p className="text-xs text-faint">
                  Your review:{" "}
                  <span className="font-medium text-muted">
                    {viewerReview
                      ? reviewerLabel(viewerReview.state)
                      : "Not submitted"}
                  </span>
                </p>
              </div>
            ) : null}

            <SidebarSection title="Reviewers">
              {mr.reviewers.length === 0 ? (
                <p className="text-xs text-faint">No reviewers requested</p>
              ) : (
                <div className="space-y-2.5">
                  {mr.reviewers.map((reviewer) => (
                    <div
                      key={reviewer.id}
                      className="flex items-center gap-2.5"
                    >
                      <Avatar
                        name={reviewer.name}
                        src={reviewer.image}
                        className="size-6"
                      />
                      <span className="min-w-0 flex-1 truncate text-[13px] text-ink">
                        {reviewer.name}
                      </span>
                      <Badge tone={reviewerTone(reviewer.state)}>
                        {reviewerLabel(reviewer.state)}
                      </Badge>
                    </div>
                  ))}
                </div>
              )}
              <div className="mt-3 flex items-center gap-1.5 text-xs text-faint">
                <CheckCircle2
                  className="size-3.5 text-green"
                  strokeWidth={1.5}
                />
                {mr.approvalCount} approval{mr.approvalCount === 1 ? "" : "s"}{" "}
                on current head
              </div>
            </SidebarSection>

            <SidebarSection title="Assignees">
              {mr.assignees.length === 0 ? (
                <p className="text-xs text-faint">Unassigned</p>
              ) : (
                <div className="space-y-2">
                  {mr.assignees.map((person) => (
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

            <SidebarSection title="Milestone">
              {mr.milestone ? (
                <div className="flex items-center gap-2 text-[13px] text-ink">
                  <Clock className="size-4 text-muted" strokeWidth={1.5} />
                  {mr.milestone.title}
                </div>
              ) : (
                <p className="text-xs text-faint">No milestone</p>
              )}
            </SidebarSection>

            <SidebarSection title="Details">
              <dl className="space-y-2 text-xs">
                <div className="flex justify-between gap-2">
                  <dt className="text-faint">Source</dt>
                  <dd className="truncate font-mono text-ink">
                    {mr.sourceBranch}
                  </dd>
                </div>
                <div className="flex justify-between gap-2">
                  <dt className="text-faint">Target</dt>
                  <dd className="truncate font-mono text-ink">
                    {mr.targetBranch}
                  </dd>
                </div>
                <div className="flex justify-between gap-2">
                  <dt className="text-faint">Created</dt>
                  <dd className="text-ink">{dateTime(mr.createdAt)}</dd>
                </div>
                <div className="flex justify-between gap-2">
                  <dt className="text-faint">Updated</dt>
                  <dd className="text-ink">{relativeTime(mr.updatedAt)}</dd>
                </div>
                {mr.headSha ? (
                  <div className="flex justify-between gap-2">
                    <dt className="text-faint">Head</dt>
                    <dd className="font-mono">
                      <Link
                        to={`${base}/repository/commits/${mr.headSha}`}
                        className="text-accent hover:underline"
                      >
                        {mr.headSha.slice(0, 8)}
                      </Link>
                    </dd>
                  </div>
                ) : null}
                {mr.baseSha ? (
                  <div className="flex justify-between gap-2">
                    <dt className="text-faint">Base</dt>
                    <dd className="font-mono">
                      <Link
                        to={`${base}/repository/commits/${mr.baseSha}`}
                        className="text-accent hover:underline"
                      >
                        {mr.baseSha.slice(0, 8)}
                      </Link>
                    </dd>
                  </div>
                ) : null}
              </dl>
            </SidebarSection>
          </div>
        </aside>
      </div>

      <Dialog open={cliOpen} onOpenChange={setCliOpen}>
        <DialogContent className="max-w-xl">
          <DialogHeader>
            <DialogTitle>Merge from the command line</DialogTitle>
            <DialogDescription>
              Pushing the merged target branch automatically updates this merge
              request in {appName}.
            </DialogDescription>
          </DialogHeader>
          <div className="relative">
            <pre className="overflow-x-auto rounded-xl border border-line bg-[#161619] p-4 pr-14 font-mono text-xs leading-6 text-[#ededef]">
              {mergeCommands}
            </pre>
            <button
              type="button"
              aria-label="Copy merge commands"
              className="absolute right-2 top-2 flex size-10 items-center justify-center rounded-lg text-[#a1a1aa] transition-colors hover:bg-white/10 hover:text-white"
              onClick={() => {
                void copyText(mergeCommands).then(() =>
                  toast.success("Commands copied")
                );
              }}
            >
              <Copy className="size-4" strokeWidth={1.5} />
            </button>
          </div>
          <DialogFooter>
            <Button variant="secondary" onClick={() => setCliOpen(false)}>
              Close
            </Button>
          </DialogFooter>
        </DialogContent>
      </Dialog>

      <Dialog open={editOpen} onOpenChange={setEditOpen}>
        <DialogContent className="max-w-2xl">
          <DialogHeader>
            <DialogTitle>Edit merge request</DialogTitle>
            <DialogDescription>
              Changing reviewers or the target branch resets existing approvals.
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
              <Label htmlFor="mr-edit-title">Title</Label>
              <Input
                id="mr-edit-title"
                value={editTitle}
                onChange={(event) => setEditTitle(event.target.value)}
                required
              />
            </div>
            <div className="space-y-1.5">
              <Label htmlFor="mr-edit-description">Description</Label>
              <Textarea
                id="mr-edit-description"
                value={editDescription}
                onChange={(event) => setEditDescription(event.target.value)}
                rows={5}
              />
            </div>
            <div className="grid gap-4 sm:grid-cols-2">
              <div className="space-y-1.5">
                <Label htmlFor="mr-edit-target">Target branch</Label>
                <Select
                  id="mr-edit-target"
                  value={editTarget}
                  onChange={(event) => setEditTarget(event.target.value)}
                  className="font-mono text-xs"
                >
                  {(repository.data?.branches ?? []).map((branch) => (
                    <option key={branch.name} value={branch.name}>
                      {branch.name}
                    </option>
                  ))}
                </Select>
              </div>
              <div className="space-y-1.5">
                <Label htmlFor="mr-edit-milestone">Milestone</Label>
                <Select
                  id="mr-edit-milestone"
                  value={editMilestone}
                  onChange={(event) => setEditMilestone(event.target.value)}
                >
                  <option value="">None</option>
                  {(milestones.data?.milestones ?? []).map((milestone) => (
                    <option key={milestone.id} value={milestone.id}>
                      {milestone.title}
                    </option>
                  ))}
                </Select>
              </div>
            </div>

            <label className="flex min-h-10 cursor-pointer items-center gap-2.5 text-sm text-muted">
              <input
                type="checkbox"
                checked={editDraft}
                onChange={(event) => setEditDraft(event.target.checked)}
                className="size-4 accent-[var(--accent)]"
              />
              Mark as draft
            </label>

            <div className="grid gap-4 sm:grid-cols-2">
              <div className="space-y-2">
                <div className="flex items-center gap-1.5">
                  <Users className="size-4 text-muted" strokeWidth={1.5} />
                  <Label>Reviewers</Label>
                </div>
                <div className="max-h-36 space-y-1 overflow-y-auto rounded-xl border border-line p-2">
                  {(members.data?.members ?? [])
                    .filter((member) => member.user.id !== mr.author.id)
                    .map((member) => {
                      const selected = editReviewers.includes(member.user.id);
                      return (
                        <label
                          key={member.user.id}
                          className="flex min-h-10 cursor-pointer items-center gap-2 rounded-lg px-2 text-sm hover:bg-canvas"
                        >
                          <input
                            type="checkbox"
                            checked={selected}
                            onChange={() =>
                              setEditReviewers((current) =>
                                selected
                                  ? current.filter(
                                      (id) => id !== member.user.id
                                    )
                                  : [...current, member.user.id]
                              )
                            }
                            className="size-4 accent-[var(--accent)]"
                          />
                          <Avatar
                            name={member.user.name}
                            src={member.user.image}
                            className="size-5"
                          />
                          <span className="truncate">{member.user.name}</span>
                        </label>
                      );
                    })}
                </div>
              </div>
              <div className="space-y-2">
                <Label>Assignees</Label>
                <div className="max-h-36 space-y-1 overflow-y-auto rounded-xl border border-line p-2">
                  {(members.data?.members ?? []).map((member) => {
                    const selected = editAssignees.includes(member.user.id);
                    return (
                      <label
                        key={member.user.id}
                        className="flex min-h-10 cursor-pointer items-center gap-2 rounded-lg px-2 text-sm hover:bg-canvas"
                      >
                        <input
                          type="checkbox"
                          checked={selected}
                          onChange={() =>
                            setEditAssignees((current) =>
                              selected
                                ? current.filter((id) => id !== member.user.id)
                                : [...current, member.user.id]
                            )
                          }
                          className="size-4 accent-[var(--accent)]"
                        />
                        <Avatar
                          name={member.user.name}
                          src={member.user.image}
                          className="size-5"
                        />
                        <span className="truncate">{member.user.name}</span>
                      </label>
                    );
                  })}
                </div>
              </div>
            </div>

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
                disabled={update.isPending || !editTitle.trim()}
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
