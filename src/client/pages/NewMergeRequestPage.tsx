import { useMutation } from "@tanstack/react-query";
import {
  ArrowLeft,
  ArrowRight,
  FileDiff,
  GitBranch,
  GitCommit,
  GitPullRequest,
  Loader2,
  Users,
} from "lucide-react";
import { useEffect, useState, type FormEvent } from "react";
import {
  Link,
  useNavigate,
  useParams,
  useSearchParams,
} from "react-router-dom";
import { toast } from "sonner";
import { DiffBrowser } from "@/components/DiffBrowser";
import { EmptyState } from "@/components/EmptyState";
import { PageHeader } from "@/components/PageHeader";
import { Avatar } from "@/components/ui/avatar";
import { Button } from "@/components/ui/button";
import {
  Dialog,
  DialogContent,
  DialogHeader,
  DialogTitle,
} from "@/components/ui/dialog";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { Select } from "@/components/ui/select";
import { Textarea } from "@/components/ui/textarea";
import { api, errorMessage, qs } from "@/lib/api";
import {
  useMe,
  useMilestones,
  useProjectMembers,
  useRepository,
  useRepositoryCompare,
} from "@/lib/queries";
import type {
  MergeRequestPatchResponse,
  MergeRequestResponse,
} from "@/lib/types";
import { cn, relativeTime } from "@/lib/utils";
import { useProjectContext } from "./ProjectLayout";

export function NewMergeRequestPage() {
  const { groupSlug = "", projectSlug = "" } = useParams();
  const context = useProjectContext();
  const navigate = useNavigate();
  const [searchParams] = useSearchParams();
  const me = useMe();
  const repository = useRepository(groupSlug, projectSlug);
  const members = useProjectMembers(groupSlug, projectSlug);
  const milestones = useMilestones(groupSlug, projectSlug);
  const base = `/groups/${groupSlug}/${projectSlug}`;
  const apiBase = `/groups/${groupSlug}/projects/${projectSlug}`;

  const branches = repository.data?.branches ?? [];
  const [sourceBranch, setSourceBranch] = useState(
    searchParams.get("source") ?? ""
  );
  const [targetBranch, setTargetBranch] = useState(
    searchParams.get("target") ?? context.project.defaultBranch
  );
  const [title, setTitle] = useState("");
  const [description, setDescription] = useState("");
  const [reviewerIds, setReviewerIds] = useState<string[]>([]);
  const [assigneeIds, setAssigneeIds] = useState<string[]>([]);
  const [milestoneId, setMilestoneId] = useState("");
  const [draft, setDraft] = useState(false);
  const [previewOpen, setPreviewOpen] = useState(false);
  const [previewTab, setPreviewTab] = useState<"changes" | "commits">(
    "changes"
  );

  useEffect(() => {
    if (sourceBranch) return;
    if (branches.length === 0) return;
    const candidate = branches.find(
      (branch) => branch.name !== context.project.defaultBranch
    );
    setSourceBranch(candidate?.name ?? branches[0]!.name);
  }, [branches, context.project.defaultBranch, sourceBranch]);

  useEffect(() => {
    if (targetBranch) return;
    setTargetBranch(context.project.defaultBranch);
  }, [context.project.defaultBranch, targetBranch]);

  useEffect(() => {
    if (sourceBranch && sourceBranch === targetBranch) {
      const candidate = branches.find((branch) => branch.name !== targetBranch);
      if (candidate) setSourceBranch(candidate.name);
    }
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [branches.length]);

  const membersById = new Map(
    (members.data?.members ?? []).map((member) => [member.user.id, member.user])
  );
  const memberOptions = [...membersById.values()];
  const reviewerOptions = memberOptions.filter(
    (person) => person.id !== me.data?.user.id
  );

  const create = useMutation({
    mutationFn: () =>
      api.post<MergeRequestResponse>(`${apiBase}/merge_requests`, {
        title,
        description,
        sourceBranch,
        targetBranch,
        reviewerIds,
        assigneeIds,
        milestoneId: milestoneId || null,
        draft,
      }),
    onSuccess: (response) => {
      toast.success("Merge request opened");
      navigate(`${base}/merge_requests/${response.mergeRequest.iid}`);
    },
    onError: (error) => toast.error(errorMessage(error)),
  });

  function submit(event: FormEvent) {
    event.preventDefault();
    if (!sourceBranch || !targetBranch) {
      toast.error("Choose both branches");
      return;
    }
    if (sourceBranch === targetBranch) {
      toast.error("Source and target branches must differ");
      return;
    }
    create.mutate();
  }

  const sourceAvailable = branches.some(
    (branch) => branch.name === sourceBranch
  );
  const targetAvailable = branches.some(
    (branch) => branch.name === targetBranch
  );
  const canCompare = Boolean(
    sourceAvailable &&
    targetAvailable &&
    sourceBranch &&
    targetBranch &&
    sourceBranch !== targetBranch
  );
  const compare = useRepositoryCompare(
    groupSlug,
    projectSlug,
    targetBranch,
    sourceBranch,
    canCompare
  );

  return (
    <div className="space-y-6">
      <PageHeader
        breadcrumb={
          <Link
            to={`${base}/merge_requests`}
            className="inline-flex min-h-9 items-center gap-1.5 text-xs font-medium text-muted hover:text-ink"
          >
            <ArrowLeft className="size-3.5" strokeWidth={1.5} />
            Merge requests
          </Link>
        }
        title="New merge request"
        actions={
          canCompare ? (
            <Button
              type="button"
              variant="secondary"
              onClick={() => setPreviewOpen(true)}
            >
              <FileDiff className="size-4" strokeWidth={1.5} />
              Preview diff
              {compare.data ? (
                <span className="font-mono text-xs text-muted">
                  ({compare.data.files.length})
                </span>
              ) : null}
            </Button>
          ) : null
        }
      />

      {repository.isLoading ? (
        <div className="h-80 rounded-xl bg-elevated" />
      ) : branches.length === 0 ? (
        <EmptyState
          icon={GitBranch}
          title="No branches synced yet"
          description="Push a branch before opening a merge request."
          action={
            <Button asChild variant="secondary">
              <Link to={`${base}/repository`}>Open repository</Link>
            </Button>
          }
        />
      ) : branches.length === 1 ? (
        <EmptyState
          icon={GitPullRequest}
          title="Only one branch exists"
          description="Push or create a feature branch before opening a merge request."
          action={
            <Button asChild variant="secondary">
              <Link to={`${base}/repository/branches`}>Manage branches</Link>
            </Button>
          }
        />
      ) : (
        <form
          onSubmit={submit}
          className="grid gap-6 xl:grid-cols-[minmax(0,1.5fr)_minmax(320px,0.75fr)]"
        >
          <div className="overflow-hidden rounded-xl border border-line bg-surface shadow-card">
            <div className="grid gap-4 border-b border-line bg-canvas/50 p-5 sm:grid-cols-[1fr_auto_1fr] sm:items-end">
              <div className="space-y-1.5">
                <Label htmlFor="source-branch">Source branch</Label>
                <Select
                  id="source-branch"
                  value={sourceBranch}
                  onChange={(event) => setSourceBranch(event.target.value)}
                  className="font-mono text-xs"
                  required
                >
                  <option value="">Choose a branch</option>
                  {branches.map((branch) => (
                    <option key={branch.name} value={branch.name}>
                      {branch.name}
                    </option>
                  ))}
                </Select>
              </div>
              <div className="hidden pb-3 text-faint sm:block">
                <ArrowRight className="size-4" strokeWidth={1.5} />
              </div>
              <div className="space-y-1.5">
                <Label htmlFor="target-branch">Target branch</Label>
                <Select
                  id="target-branch"
                  value={targetBranch}
                  onChange={(event) => setTargetBranch(event.target.value)}
                  className="font-mono text-xs"
                  required
                >
                  <option value="">Choose a branch</option>
                  {branches.map((branch) => (
                    <option key={branch.name} value={branch.name}>
                      {branch.name}
                    </option>
                  ))}
                </Select>
              </div>
              {!sourceAvailable ||
              !targetAvailable ||
              sourceBranch === targetBranch ? (
                <p className="text-xs text-red sm:col-span-3">
                  Choose two different branches.
                </p>
              ) : null}
            </div>

            <div className="space-y-5 p-6">
              <div className="space-y-1.5">
                <Label htmlFor="mr-title">Title</Label>
                <Input
                  id="mr-title"
                  autoFocus
                  required
                  value={title}
                  onChange={(event) => setTitle(event.target.value)}
                  placeholder="Summarize the change"
                />
              </div>
              <div className="space-y-1.5">
                <Label htmlFor="mr-description">Description</Label>
                <Textarea
                  id="mr-description"
                  rows={8}
                  value={description}
                  onChange={(event) => setDescription(event.target.value)}
                  placeholder="What changed, why it changed, and what reviewers should focus on. Markdown is supported."
                />
              </div>
            </div>

            <div className="flex flex-wrap items-center justify-between gap-3 border-t border-line bg-canvas/40 px-6 py-4">
              <label className="flex min-h-10 cursor-pointer items-center gap-2.5 text-sm text-muted">
                <input
                  type="checkbox"
                  checked={draft}
                  onChange={(event) => setDraft(event.target.checked)}
                  className="size-4 accent-[var(--accent)]"
                />
                Mark as draft
              </label>

              <div className="flex items-center gap-2">
                <Button asChild variant="ghost">
                  <Link to={`${base}/merge_requests`}>Cancel</Link>
                </Button>
                <Button
                  type="submit"
                  variant="primary"
                  disabled={
                    create.isPending ||
                    !title.trim() ||
                    !sourceBranch ||
                    !targetBranch ||
                    sourceBranch === targetBranch
                  }
                >
                  {create.isPending ? (
                    <Loader2 className="size-4 animate-spin" />
                  ) : (
                    <GitPullRequest className="size-4" strokeWidth={1.5} />
                  )}
                  Open merge request
                </Button>
              </div>
            </div>
          </div>

          <aside className="space-y-5">
            {canCompare ? (
              <div className="rounded-xl border border-line bg-surface p-5 shadow-card">
                <div className="flex items-center justify-between gap-2">
                  <p className="mono-label">Comparison summary</p>
                  <button
                    type="button"
                    onClick={() => setPreviewOpen(true)}
                    className="min-h-9 rounded-md px-2 text-xs font-medium text-accent hover:bg-accent-soft"
                  >
                    Inspect diff
                  </button>
                </div>
                {compare.isLoading ? (
                  <p className="mt-2 text-xs text-muted">Comparing branches…</p>
                ) : compare.data ? (
                  <div className="mt-3 grid grid-cols-2 gap-3">
                    <div className="rounded-lg border border-line bg-canvas px-3.5 py-2.5">
                      <p className="text-xs text-faint">Commits</p>
                      <p className="mt-1 font-mono text-lg font-medium tabular-nums text-ink">
                        {compare.data.commits.length}
                      </p>
                    </div>
                    <div className="rounded-lg border border-line bg-canvas px-3.5 py-2.5">
                      <p className="text-xs text-faint">Changed files</p>
                      <p className="mt-1 font-mono text-lg font-medium tabular-nums text-ink">
                        {compare.data.files.length}
                      </p>
                    </div>
                  </div>
                ) : null}
              </div>
            ) : null}

            <div className="space-y-4 rounded-xl border border-line bg-surface p-5 shadow-card">
              <div className="space-y-1.5">
                <Label htmlFor="mr-milestone">Milestone</Label>
                <Select
                  id="mr-milestone"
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

              <div className="space-y-2 border-t border-line pt-4">
                <div className="flex items-center gap-1.5">
                  <Users className="size-4 text-muted" strokeWidth={1.5} />
                  <Label>Reviewers</Label>
                </div>
                <div className="max-h-36 space-y-1 overflow-y-auto rounded-lg border border-line p-1.5">
                  {reviewerOptions.length === 0 ? (
                    <p className="px-2 py-2 text-xs text-faint">
                      No other project members yet.
                    </p>
                  ) : (
                    reviewerOptions.map((person) => {
                      const selected = reviewerIds.includes(person.id);
                      return (
                        <label
                          key={person.id}
                          className="flex min-h-10 cursor-pointer items-center gap-2 rounded-md px-2 text-sm hover:bg-canvas"
                        >
                          <input
                            type="checkbox"
                            checked={selected}
                            onChange={() =>
                              setReviewerIds((current) =>
                                selected
                                  ? current.filter((id) => id !== person.id)
                                  : [...current, person.id]
                              )
                            }
                            className="size-4 accent-[var(--accent)]"
                          />
                          <Avatar
                            name={person.name}
                            src={person.image}
                            className="size-5"
                          />
                          <span className="truncate">{person.name}</span>
                        </label>
                      );
                    })
                  )}
                </div>
              </div>

              <div className="space-y-2 border-t border-line pt-4">
                <Label>Assignees</Label>
                <div className="max-h-36 space-y-1 overflow-y-auto rounded-lg border border-line p-1.5">
                  {memberOptions.length === 0 ? (
                    <p className="px-2 py-2 text-xs text-faint">
                      No project members yet.
                    </p>
                  ) : (
                    memberOptions.map((person) => {
                      const selected = assigneeIds.includes(person.id);
                      return (
                        <label
                          key={person.id}
                          className="flex min-h-10 cursor-pointer items-center gap-2 rounded-md px-2 text-sm hover:bg-canvas"
                        >
                          <input
                            type="checkbox"
                            checked={selected}
                            onChange={() =>
                              setAssigneeIds((current) =>
                                selected
                                  ? current.filter((id) => id !== person.id)
                                  : [...current, person.id]
                              )
                            }
                            className="size-4 accent-[var(--accent)]"
                          />
                          <Avatar
                            name={person.name}
                            src={person.image}
                            className="size-5"
                          />
                          <span className="truncate">{person.name}</span>
                        </label>
                      );
                    })
                  )}
                </div>
              </div>
            </div>
          </aside>
        </form>
      )}

      <Dialog open={previewOpen} onOpenChange={setPreviewOpen}>
        <DialogContent className="max-w-5xl">
          <DialogHeader>
            <DialogTitle className="font-mono text-base">
              {sourceBranch} → {targetBranch}
            </DialogTitle>
          </DialogHeader>

          <div className="mb-4 flex gap-1 border-b border-line">
            {(
              [
                ["changes", "Changes", FileDiff, compare.data?.files.length],
                ["commits", "Commits", GitCommit, compare.data?.commits.length],
              ] as const
            ).map(([value, label, Icon, count]) => (
              <button
                key={value}
                type="button"
                onClick={() => setPreviewTab(value)}
                className={cn(
                  "relative flex h-11 items-center gap-2 px-3.5 text-sm font-medium text-muted transition-colors hover:text-ink",
                  previewTab === value &&
                    "text-ink after:absolute after:inset-x-2 after:bottom-0 after:h-0.5 after:rounded-full after:bg-accent"
                )}
              >
                <Icon className="size-4" strokeWidth={1.5} />
                {label}
                {typeof count === "number" ? (
                  <span className="font-mono text-xs tabular-nums text-faint">
                    {count}
                  </span>
                ) : null}
              </button>
            ))}
          </div>

          {previewTab === "changes" ? (
            <DiffBrowser
              files={compare.data?.files ?? []}
              isLoading={compare.isLoading}
              error={compare.error}
              truncated={compare.data?.truncated}
              baseOutdated={compare.data?.baseOutdated}
              emptyTitle="No changed files"
              emptyDescription="The selected source branch has no file differences against the target."
              viewFileRef={compare.data?.headSha}
              projectBasePath={base}
              patchQueryKey={(file) => [
                "repository",
                groupSlug,
                projectSlug,
                "compare",
                targetBranch,
                sourceBranch,
                "patch",
                file.path,
                file.oldPath,
              ]}
              fetchPatch={(file) =>
                api.get<MergeRequestPatchResponse>(
                  `${apiBase}/repository/compare/file${qs({
                    base: targetBranch,
                    head: sourceBranch,
                    path: file.path,
                    oldPath:
                      file.oldPath && file.oldPath !== file.path
                        ? file.oldPath
                        : undefined,
                  })}`
                )
              }
            />
          ) : (
            <div className="overflow-hidden rounded-xl border border-line bg-surface">
              {compare.isLoading ? (
                <div className="h-32 bg-elevated/60" />
              ) : (compare.data?.commits.length ?? 0) === 0 ? (
                <p className="px-5 py-10 text-center text-sm text-muted">
                  No commits ahead of {targetBranch}.
                </p>
              ) : (
                <div className="divide-y divide-line">
                  {compare.data?.commits.map((commit) => (
                    <div
                      key={commit.hash}
                      className="flex items-center gap-3 px-4 py-3"
                    >
                      <GitCommit
                        className="size-4 shrink-0 text-faint"
                        strokeWidth={1.5}
                      />
                      <div className="min-w-0 flex-1">
                        <p className="truncate text-sm font-medium text-ink">
                          {commit.message.split("\n")[0]}
                        </p>
                        <p className="mt-0.5 text-xs text-faint">
                          {commit.author.name} ·{" "}
                          {relativeTime(commit.committedAt)}
                        </p>
                      </div>
                      <span className="font-mono text-xs text-muted">
                        {commit.hash.slice(0, 8)}
                      </span>
                    </div>
                  ))}
                </div>
              )}
            </div>
          )}
        </DialogContent>
      </Dialog>
    </div>
  );
}
