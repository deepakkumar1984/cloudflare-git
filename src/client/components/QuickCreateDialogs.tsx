import { useMutation, useQueryClient } from "@tanstack/react-query";
import {
  Check,
  ChevronDown,
  GitBranch,
  GitFork,
  Loader2,
  Lock,
  Users,
} from "lucide-react";
import { useEffect, useState, type FormEvent } from "react";
import { Link, useNavigate } from "react-router-dom";
import { toast } from "sonner";
import { Markdown } from "@/components/Markdown";
import { Avatar } from "@/components/ui/avatar";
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
  useLabels,
  useMe,
  useMilestones,
  useProjectMembers,
} from "@/lib/queries";
import type { GroupSummary, Issue, ProjectSummary } from "@/lib/types";
import { cn, slugPreview } from "@/lib/utils";

export function NewGroupDialog({
  open,
  onOpenChange,
}: {
  open: boolean;
  onOpenChange: (open: boolean) => void;
}) {
  const navigate = useNavigate();
  const queryClient = useQueryClient();
  const [name, setName] = useState("");
  const [slug, setSlug] = useState("");
  const [slugTouched, setSlugTouched] = useState(false);
  const [description, setDescription] = useState("");
  const [visibility, setVisibility] = useState<"private" | "internal">(
    "private"
  );
  const [error, setError] = useState<string | null>(null);

  useEffect(() => {
    if (!open) {
      setName("");
      setSlug("");
      setSlugTouched(false);
      setDescription("");
      setVisibility("private");
      setError(null);
    }
  }, [open]);

  const mutation = useMutation({
    mutationFn: () =>
      api.post<{ group: GroupSummary }>("/groups", {
        name,
        slug,
        description,
        visibility,
      }),
    onSuccess: async ({ group }) => {
      await queryClient.invalidateQueries({ queryKey: ["me"] });
      toast.success(`Group "${group.name}" created`);
      onOpenChange(false);
      navigate(`/groups/${group.slug}`);
    },
    onError: (cause) => setError(errorMessage(cause)),
  });

  function submit(event: FormEvent) {
    event.preventDefault();
    setError(null);
    mutation.mutate();
  }

  return (
    <Dialog open={open} onOpenChange={onOpenChange}>
      <DialogContent className="max-w-xl">
        <DialogHeader>
          <DialogTitle>Create group</DialogTitle>
          <DialogDescription>
            Organize related repositories and team access in one place
          </DialogDescription>
        </DialogHeader>

        <form onSubmit={submit} className="space-y-4">
          <div className="grid gap-4 sm:grid-cols-2">
            <div className="space-y-1.5">
              <Label htmlFor="modal-group-name">Group name</Label>
              <Input
                id="modal-group-name"
                required
                autoFocus
                maxLength={100}
                value={name}
                onChange={(event) => {
                  const value = event.target.value;
                  setName(value);
                  if (!slugTouched) setSlug(slugPreview(value));
                }}
                placeholder="Platform team"
              />
            </div>

            <div className="space-y-1.5">
              <Label htmlFor="modal-group-slug">URL path</Label>
              <div className="flex h-11 w-full items-center rounded-lg border border-line bg-surface px-3 transition-colors hover:border-line-strong focus-within:border-accent focus-within:ring-2 focus-within:ring-accent/15">
                <span className="shrink-0 font-mono text-xs text-faint">
                  /groups/
                </span>
                <input
                  id="modal-group-slug"
                  required
                  value={slug}
                  onChange={(event) => {
                    setSlugTouched(true);
                    setSlug(slugPreview(event.target.value));
                  }}
                  className="min-w-0 flex-1 bg-transparent font-mono text-sm text-ink outline-none placeholder:text-faint"
                  placeholder="platform"
                  pattern="[a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?"
                />
              </div>
            </div>
          </div>

          <div className="space-y-1.5">
            <Label htmlFor="modal-group-description">Description</Label>
            <Textarea
              id="modal-group-description"
              rows={2}
              maxLength={2000}
              value={description}
              onChange={(event) => setDescription(event.target.value)}
              placeholder="Optional summary of what belongs here"
              className="min-h-20"
            />
          </div>

          <fieldset className="space-y-2">
            <legend className="text-[13px] font-medium text-ink">
              Visibility
            </legend>
            <div className="grid gap-2.5 sm:grid-cols-2">
              {[
                {
                  value: "private" as const,
                  icon: Lock,
                  title: "Private",
                  text: "Only members can view",
                },
                {
                  value: "internal" as const,
                  icon: Users,
                  title: "Internal",
                  text: "Signed-in users can view",
                },
              ].map((option) => (
                <button
                  key={option.value}
                  type="button"
                  onClick={() => setVisibility(option.value)}
                  className={cn(
                    "flex min-h-14 items-start gap-3 rounded-xl border p-3.5 text-left transition-colors",
                    visibility === option.value
                      ? "border-accent bg-accent-soft/50"
                      : "border-line bg-surface hover:border-line-strong"
                  )}
                >
                  <option.icon
                    className={cn(
                      "mt-0.5 size-4 shrink-0",
                      visibility === option.value ? "text-accent" : "text-muted"
                    )}
                    strokeWidth={1.5}
                  />
                  <span>
                    <span className="block text-sm font-medium text-ink">
                      {option.title}
                    </span>
                    <span className="block text-xs text-muted">
                      {option.text}
                    </span>
                  </span>
                </button>
              ))}
            </div>
          </fieldset>

          {error ? (
            <p
              role="alert"
              className="rounded-lg border border-red/20 bg-red-soft px-3.5 py-2.5 text-[13px] text-red"
            >
              {error}
            </p>
          ) : null}

          <DialogFooter>
            <Button
              type="button"
              variant="ghost"
              onClick={() => onOpenChange(false)}
            >
              Cancel
            </Button>
            <Button
              type="submit"
              variant="primary"
              disabled={mutation.isPending || !name.trim() || !slug.trim()}
            >
              {mutation.isPending ? (
                <Loader2 className="size-4 animate-spin" />
              ) : null}
              Create group
            </Button>
          </DialogFooter>
        </form>
      </DialogContent>
    </Dialog>
  );
}

export function NewProjectDialog({
  open,
  onOpenChange,
  defaultGroupSlug,
}: {
  open: boolean;
  onOpenChange: (open: boolean) => void;
  defaultGroupSlug?: string;
}) {
  const navigate = useNavigate();
  const queryClient = useQueryClient();
  const me = useMe();
  const writableGroups = (me.data?.groups ?? []).filter(
    (g) => !g.archivedAt && (g.role === "owner" || g.role === "maintainer")
  );
  const [groupSlug, setGroupSlug] = useState(defaultGroupSlug || "");
  const [name, setName] = useState("");
  const [slug, setSlug] = useState("");
  const [slugTouched, setSlugTouched] = useState(false);
  const [description, setDescription] = useState("");
  const [visibility, setVisibility] = useState<"private" | "internal">(
    "private"
  );
  const [defaultBranch, setDefaultBranch] = useState("main");
  const [error, setError] = useState<string | null>(null);

  useEffect(() => {
    if (open) {
      const initialGroup =
        defaultGroupSlug ||
        writableGroups.find((g) => g.personal)?.slug ||
        writableGroups[0]?.slug ||
        "";
      setGroupSlug(initialGroup);
      setName("");
      setSlug("");
      setSlugTouched(false);
      setDescription("");
      setVisibility("private");
      setDefaultBranch("main");
      setError(null);
    }
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [open, defaultGroupSlug]);

  const activeGroup = writableGroups.find((g) => g.slug === groupSlug);
  const internalAllowed = activeGroup?.visibility === "internal";

  useEffect(() => {
    if (!internalAllowed && visibility === "internal") {
      setVisibility("private");
    }
  }, [internalAllowed, visibility]);

  const mutation = useMutation({
    mutationFn: () =>
      api.post<{ project: ProjectSummary }>(`/groups/${groupSlug}/projects`, {
        name,
        slug,
        description,
        visibility,
        defaultBranch,
      }),
    onSuccess: async ({ project }) => {
      await Promise.all([
        queryClient.invalidateQueries({ queryKey: ["group", groupSlug] }),
        queryClient.invalidateQueries({ queryKey: ["me"] }),
        queryClient.invalidateQueries({ queryKey: ["dashboard"] }),
      ]);
      toast.success(`Project "${project.name}" created`);
      onOpenChange(false);
      navigate(`/groups/${groupSlug}/${project.slug}`);
    },
    onError: (cause) => setError(errorMessage(cause)),
  });

  function submit(event: FormEvent) {
    event.preventDefault();
    if (!groupSlug) {
      setError("Choose a group first");
      return;
    }
    setError(null);
    mutation.mutate();
  }

  return (
    <Dialog open={open} onOpenChange={onOpenChange}>
      <DialogContent className="max-w-xl">
        <DialogHeader>
          <DialogTitle>New project</DialogTitle>
          <DialogDescription>
            Create a Git repository with issues, boards, and merge requests
          </DialogDescription>
        </DialogHeader>

        <form onSubmit={submit} className="space-y-4">
          {!defaultGroupSlug && writableGroups.length > 0 ? (
            <div className="space-y-1.5">
              <Label htmlFor="modal-project-group">Group</Label>
              <Select
                id="modal-project-group"
                value={groupSlug}
                onChange={(event) => setGroupSlug(event.target.value)}
              >
                {writableGroups.map((group) => (
                  <option key={group.id} value={group.slug}>
                    {group.name} ({group.slug})
                  </option>
                ))}
              </Select>
            </div>
          ) : null}

          <div className="grid gap-4 sm:grid-cols-2">
            <div className="space-y-1.5">
              <Label htmlFor="modal-project-name">Project name</Label>
              <Input
                id="modal-project-name"
                required
                autoFocus
                maxLength={100}
                value={name}
                onChange={(event) => {
                  const value = event.target.value;
                  setName(value);
                  if (!slugTouched) setSlug(slugPreview(value));
                }}
                placeholder="API gateway"
              />
            </div>

            <div className="space-y-1.5">
              <Label htmlFor="modal-project-slug">URL path</Label>
              <Input
                id="modal-project-slug"
                required
                value={slug}
                onChange={(event) => {
                  setSlugTouched(true);
                  setSlug(slugPreview(event.target.value));
                }}
                className="font-mono text-sm"
                placeholder="api-gateway"
                pattern="[a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?"
              />
            </div>
          </div>

          <div className="grid gap-4 sm:grid-cols-2">
            <div className="space-y-1.5">
              <Label htmlFor="modal-default-branch">Default branch</Label>
              <div className="relative">
                <GitBranch
                  className="pointer-events-none absolute left-3.5 top-1/2 size-4 -translate-y-1/2 text-faint"
                  strokeWidth={1.5}
                />
                <Input
                  id="modal-default-branch"
                  required
                  value={defaultBranch}
                  onChange={(event) => setDefaultBranch(event.target.value)}
                  className="pl-10 font-mono text-sm"
                />
              </div>
            </div>

            <div className="space-y-1.5">
              <Label>Visibility</Label>
              <div className="grid grid-cols-2 gap-2">
                {(
                  [
                    { value: "private", label: "Private", icon: Lock },
                    { value: "internal", label: "Internal", icon: Users },
                  ] as const
                ).map((option) => (
                  <button
                    key={option.value}
                    type="button"
                    disabled={option.value === "internal" && !internalAllowed}
                    onClick={() => setVisibility(option.value)}
                    className={cn(
                      "flex h-11 items-center justify-center gap-1.5 rounded-lg border px-3 text-[13px] font-medium transition-colors disabled:opacity-45",
                      visibility === option.value
                        ? "border-accent bg-accent-soft text-accent-strong"
                        : "border-line bg-surface text-muted hover:border-line-strong hover:text-ink"
                    )}
                  >
                    <option.icon className="size-4" strokeWidth={1.5} />
                    {option.label}
                  </button>
                ))}
              </div>
            </div>
          </div>

          <div className="space-y-1.5">
            <Label htmlFor="modal-project-description">Description</Label>
            <Textarea
              id="modal-project-description"
              rows={2}
              maxLength={2000}
              value={description}
              onChange={(event) => setDescription(event.target.value)}
              placeholder="Optional summary of what this repository holds"
              className="min-h-20"
            />
          </div>

          {error ? (
            <p
              role="alert"
              className="rounded-lg border border-red/20 bg-red-soft px-3.5 py-2.5 text-[13px] text-red"
            >
              {error}
            </p>
          ) : null}

          <DialogFooter className="justify-between">
            {groupSlug ? (
              <Button
                asChild
                variant="ghost"
                onClick={() => onOpenChange(false)}
              >
                <Link to={`/groups/${groupSlug}/projects/import`}>
                  <GitFork className="size-4" strokeWidth={1.5} />
                  Import repository
                </Link>
              </Button>
            ) : (
              <span />
            )}
            <div className="flex items-center gap-2">
              <Button
                type="button"
                variant="ghost"
                onClick={() => onOpenChange(false)}
              >
                Cancel
              </Button>
              <Button
                type="submit"
                variant="primary"
                disabled={
                  mutation.isPending ||
                  !name.trim() ||
                  !slug.trim() ||
                  !groupSlug
                }
              >
                {mutation.isPending ? (
                  <Loader2 className="size-4 animate-spin" />
                ) : null}
                Create project
              </Button>
            </div>
          </DialogFooter>
        </form>
      </DialogContent>
    </Dialog>
  );
}

export function NewIssueDialog({
  open,
  onOpenChange,
  groupSlug,
  projectSlug,
}: {
  open: boolean;
  onOpenChange: (open: boolean) => void;
  groupSlug: string;
  projectSlug: string;
}) {
  const navigate = useNavigate();
  const queryClient = useQueryClient();
  const labels = useLabels(groupSlug, projectSlug);
  const milestones = useMilestones(groupSlug, projectSlug);
  const members = useProjectMembers(groupSlug, projectSlug);

  const [title, setTitle] = useState("");
  const [description, setDescription] = useState("");
  const [preview, setPreview] = useState(false);
  const [showOptions, setShowOptions] = useState(false);
  const [labelIds, setLabelIds] = useState<string[]>([]);
  const [assigneeIds, setAssigneeIds] = useState<string[]>([]);
  const [milestoneId, setMilestoneId] = useState("");
  const [dueDate, setDueDate] = useState("");
  const [confidential, setConfidential] = useState(false);

  const base = `/groups/${groupSlug}/${projectSlug}`;

  useEffect(() => {
    if (!open) {
      setTitle("");
      setDescription("");
      setPreview(false);
      setShowOptions(false);
      setLabelIds([]);
      setAssigneeIds([]);
      setMilestoneId("");
      setDueDate("");
      setConfidential(false);
    }
  }, [open]);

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
      onOpenChange(false);
      navigate(`${base}/issues/${issue.iid}`);
    },
    onError: (cause) => toast.error(errorMessage(cause)),
  });

  const projectMembers = [
    ...new Map(
      (members.data?.members ?? []).map((member) => [
        member.user.id,
        member.user,
      ])
    ).values(),
  ];
  const optionCount =
    labelIds.length +
    assigneeIds.length +
    (milestoneId ? 1 : 0) +
    (dueDate ? 1 : 0) +
    (confidential ? 1 : 0);

  return (
    <Dialog open={open} onOpenChange={onOpenChange}>
      <DialogContent className="max-w-2xl">
        <DialogHeader>
          <DialogTitle>New issue</DialogTitle>
          <DialogDescription>
            Capture a task, bug report, or feature request
          </DialogDescription>
        </DialogHeader>

        <form
          onSubmit={(event) => {
            event.preventDefault();
            if (!title.trim()) return;
            mutation.mutate();
          }}
          className="space-y-4"
        >
          <div className="space-y-1.5">
            <Label htmlFor="modal-issue-title">Title</Label>
            <Input
              id="modal-issue-title"
              autoFocus
              required
              maxLength={255}
              value={title}
              onChange={(event) => setTitle(event.target.value)}
              placeholder="Short, specific summary"
            />
          </div>

          <div className="overflow-hidden rounded-xl border border-line bg-surface">
            <div className="flex items-center justify-between border-b border-line px-4 py-2">
              <span className="mono-label">Description</span>
              <div className="inline-flex rounded-lg border border-line bg-canvas p-0.5">
                <button
                  type="button"
                  onClick={() => setPreview(false)}
                  className={cn(
                    "min-h-8 rounded-md px-3 text-xs font-medium transition-colors",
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
                    "min-h-8 rounded-md px-3 text-xs font-medium transition-colors",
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
              <div className="min-h-36 px-4 py-3">
                {description ? (
                  <Markdown>{description}</Markdown>
                ) : (
                  <p className="text-sm text-faint">Nothing to preview</p>
                )}
              </div>
            ) : (
              <Textarea
                value={description}
                onChange={(event) => setDescription(event.target.value)}
                rows={5}
                maxLength={100_000}
                placeholder="Add context, steps to reproduce, or a checklist (- [ ] item)"
                className="min-h-36 rounded-none border-0 bg-transparent focus-visible:ring-0"
              />
            )}
          </div>

          <div className="rounded-xl border border-line bg-canvas/50">
            <button
              type="button"
              onClick={() => setShowOptions((openNow) => !openNow)}
              className="flex min-h-11 w-full items-center justify-between px-4 text-left text-[13px] font-medium text-ink"
            >
              <span>
                Labels, assignees & details
                {optionCount > 0 ? (
                  <span className="ml-2 font-mono text-xs text-accent-strong">
                    ({optionCount} set)
                  </span>
                ) : null}
              </span>
              <ChevronDown
                className={cn(
                  "size-4 text-muted transition-transform",
                  showOptions && "rotate-180"
                )}
                strokeWidth={1.5}
              />
            </button>

            {showOptions ? (
              <div className="space-y-4 border-t border-line p-4">
                <div className="grid gap-4 sm:grid-cols-2">
                  <div className="space-y-1.5">
                    <Label htmlFor="modal-issue-milestone">Milestone</Label>
                    <Select
                      id="modal-issue-milestone"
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
                    <Label htmlFor="modal-issue-due">Due date</Label>
                    <Input
                      id="modal-issue-due"
                      type="date"
                      value={dueDate}
                      onChange={(event) => setDueDate(event.target.value)}
                    />
                  </div>
                </div>

                {(labels.data?.labels ?? []).length > 0 ? (
                  <div className="space-y-2">
                    <Label>Labels</Label>
                    <div className="flex flex-wrap gap-2">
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
                              "inline-flex min-h-9 items-center gap-1.5 rounded-lg border px-3 text-xs font-medium transition-colors",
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
                    </div>
                  </div>
                ) : null}

                {projectMembers.length > 0 ? (
                  <div className="space-y-2">
                    <Label>Assignees</Label>
                    <div className="flex flex-wrap gap-2">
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
                              "inline-flex min-h-9 items-center gap-2 rounded-lg border px-2.5 text-xs font-medium transition-colors",
                              checked
                                ? "border-accent bg-accent-soft text-accent-strong"
                                : "border-line bg-surface text-muted hover:text-ink"
                            )}
                          >
                            <Avatar
                              name={member.name}
                              src={member.image}
                              className="size-5"
                            />
                            {member.name}
                          </button>
                        );
                      })}
                    </div>
                  </div>
                ) : null}

                <label className="flex min-h-9 cursor-pointer items-center gap-2.5 text-[13px] text-muted">
                  <input
                    type="checkbox"
                    checked={confidential}
                    onChange={(event) => setConfidential(event.target.checked)}
                    className="size-4 accent-[var(--accent)]"
                  />
                  Mark as confidential (visible to reporters and above)
                </label>
              </div>
            ) : null}
          </div>

          <DialogFooter>
            <Button
              type="button"
              variant="ghost"
              onClick={() => onOpenChange(false)}
            >
              Cancel
            </Button>
            <Button
              type="submit"
              variant="primary"
              disabled={mutation.isPending || !title.trim()}
            >
              {mutation.isPending ? (
                <Loader2 className="size-4 animate-spin" />
              ) : null}
              Open issue
            </Button>
          </DialogFooter>
        </form>
      </DialogContent>
    </Dialog>
  );
}
