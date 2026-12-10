import { useMutation, useQueryClient } from "@tanstack/react-query";
import {
  Check,
  GitBranch,
  GitCompareArrows,
  GitPullRequest,
  Loader2,
  MoreHorizontal,
  Plus,
  RefreshCw,
  Search,
  Trash2,
  X,
} from "lucide-react";
import { useState, type FormEvent } from "react";
import { Link, useParams } from "react-router-dom";
import { toast } from "sonner";
import { useConfirm } from "@/components/ConfirmDialog";
import { EmptyState } from "@/components/EmptyState";
import { ErrorState, ListSkeleton } from "@/components/FeedbackState";
import { RepositorySubNav } from "@/components/RepositorySubNav";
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
import { api, errorMessage, qs } from "@/lib/api";
import { useRepositoryBranches } from "@/lib/queries";
import type { RepositoryBranch } from "@/lib/types";
import { relativeTime } from "@/lib/utils";
import { useProjectContext } from "./ProjectLayout";

export function RepositoryBranchesPage() {
  const confirm = useConfirm();
  const { groupSlug = "", projectSlug = "" } = useParams();
  const context = useProjectContext();
  const queryClient = useQueryClient();
  const base = `/groups/${groupSlug}/${projectSlug}`;
  const apiBase = `/groups/${groupSlug}/projects/${projectSlug}`;

  const branchesQuery = useRepositoryBranches(
    groupSlug,
    projectSlug,
    context.canReadGit
  );
  const [filter, setFilter] = useState("");
  const [createOpen, setCreateOpen] = useState(false);
  const [newName, setNewName] = useState("");
  const [fromRef, setFromRef] = useState("");

  const branches = branchesQuery.data?.branches ?? [];
  const defaultBranch =
    branchesQuery.data?.defaultBranch ?? context.project.defaultBranch;
  const canWrite = Boolean(branchesQuery.data?.canWrite);
  const canDelete = Boolean(branchesQuery.data?.canDelete);
  const canManageSettings = Boolean(branchesQuery.data?.canManageSettings);

  async function invalidateAll() {
    await Promise.all([
      queryClient.invalidateQueries({
        queryKey: ["repository", groupSlug, projectSlug],
      }),
      queryClient.invalidateQueries({
        queryKey: ["project", groupSlug, projectSlug],
      }),
      queryClient.invalidateQueries({
        queryKey: ["merge_requests", groupSlug, projectSlug],
      }),
    ]);
  }

  const createBranch = useMutation({
    mutationFn: () =>
      api.post(`${apiBase}/repository/branches`, {
        name: newName.trim(),
        fromRef: fromRef || defaultBranch,
      }),
    onSuccess: async () => {
      toast.success(`Branch "${newName.trim()}" created`);
      setCreateOpen(false);
      setNewName("");
      setFromRef("");
      await invalidateAll();
    },
    onError: (error) => toast.error(errorMessage(error)),
  });

  const deleteBranch = useMutation({
    mutationFn: (name: string) =>
      api.delete(`${apiBase}/repository/branches${qs({ name })}`),
    onSuccess: async (_data, name) => {
      toast.success(`Branch "${name}" deleted`);
      await invalidateAll();
    },
    onError: (error) => toast.error(errorMessage(error)),
  });

  const setDefault = useMutation({
    mutationFn: (name: string) => api.patch(apiBase, { defaultBranch: name }),
    onSuccess: async (_data, name) => {
      toast.success(`Default branch changed to "${name}"`);
      await invalidateAll();
    },
    onError: (error) => toast.error(errorMessage(error)),
  });

  const refreshRefs = useMutation({
    mutationFn: () => api.post(`${apiBase}/repository/refresh`),
    onSuccess: async () => {
      toast.success("Branches synced");
      await invalidateAll();
    },
    onError: (error) => toast.error(errorMessage(error)),
  });

  const needle = filter.trim().toLowerCase();
  const visible = needle
    ? branches.filter((branch) => {
        const authorName =
          branch.owner?.name || branch.commit?.author.name || "";
        const username =
          branch.owner?.displayUsername || branch.owner?.username || "";
        const message = branch.commit?.message || "";
        return (
          branch.name.toLowerCase().includes(needle) ||
          authorName.toLowerCase().includes(needle) ||
          username.toLowerCase().includes(needle) ||
          message.toLowerCase().includes(needle)
        );
      })
    : branches;

  function openCreateDialog() {
    setNewName("");
    setFromRef(defaultBranch);
    setCreateOpen(true);
  }

  function submitCreate(event: FormEvent) {
    event.preventDefault();
    if (!newName.trim()) return;
    createBranch.mutate();
  }

  function branchOwnerLabel(branch: RepositoryBranch) {
    if (branch.owner) {
      return {
        name: branch.owner.name,
        sub:
          branch.owner.displayUsername || branch.owner.username
            ? `@${branch.owner.displayUsername || branch.owner.username}`
            : null,
        image: branch.owner.image,
      };
    }
    if (branch.commit?.author.name) {
      return {
        name: branch.commit.author.name,
        sub: branch.commit.author.email || null,
        image: null,
      };
    }
    return null;
  }

  return (
    <div className="space-y-5">
      <div className="flex flex-wrap items-center justify-between gap-3">
        <RepositorySubNav
          groupSlug={groupSlug}
          projectSlug={projectSlug}
          branchCount={branches.length}
        />

        <div className="flex flex-wrap items-center gap-2">
          {canManageSettings &&
          context.project.provisioningState === "ready" ? (
            <Button
              type="button"
              variant="secondary"
              disabled={refreshRefs.isPending}
              onClick={() => refreshRefs.mutate()}
            >
              {refreshRefs.isPending ? (
                <Loader2 className="size-4 animate-spin" />
              ) : (
                <RefreshCw className="size-4" strokeWidth={1.5} />
              )}
              Sync branches
            </Button>
          ) : null}
          {canWrite && branches.length > 0 ? (
            <Button type="button" variant="primary" onClick={openCreateDialog}>
              <Plus className="size-4" strokeWidth={1.5} />
              New branch
            </Button>
          ) : null}
        </div>
      </div>

      <header className="flex flex-col gap-3 sm:flex-row sm:items-center sm:justify-between">
        <div className="flex items-baseline gap-2.5">
          <h1 className="text-xl font-medium tracking-[-0.015em] text-ink">
            Branches
          </h1>
          <span className="font-mono text-xs tabular-nums text-faint">
            {visible.length}
            {needle ? ` of ${branches.length}` : " total"}
          </span>
        </div>
        {branches.length > 0 ? (
          <div className="relative w-full sm:w-80">
            <Search
              className="pointer-events-none absolute left-3.5 top-1/2 size-4 -translate-y-1/2 text-faint"
              strokeWidth={1.5}
            />
            <Input
              value={filter}
              onChange={(event) => setFilter(event.target.value)}
              placeholder="Filter branches or authors"
              className="pl-10 pr-11"
              aria-label="Filter branches"
            />
            {filter ? (
              <button
                type="button"
                onClick={() => setFilter("")}
                aria-label="Clear filter"
                className="absolute right-0.5 top-1/2 flex size-10 -translate-y-1/2 items-center justify-center rounded-md text-faint hover:text-ink"
              >
                <X className="size-4" strokeWidth={1.5} />
              </button>
            ) : null}
          </div>
        ) : null}
      </header>

      {branchesQuery.isLoading ? (
        <ListSkeleton rows={4} />
      ) : branchesQuery.error ? (
        <ErrorState
          title="Could not load branches"
          description={errorMessage(branchesQuery.error)}
          onRetry={() => void branchesQuery.refetch()}
        />
      ) : branches.length === 0 ? (
        <EmptyState
          icon={GitBranch}
          title="No branches yet"
          description="Push an initial commit using a write credential from the Clone dialog to create the first branch."
        />
      ) : visible.length === 0 ? (
        <EmptyState
          icon={Search}
          title={`No branches match “${filter}”`}
          action={
            <Button variant="secondary" onClick={() => setFilter("")}>
              Clear filter
            </Button>
          }
        />
      ) : (
        <div className="overflow-hidden rounded-xl border border-line bg-surface shadow-card">
          <div className="divide-y divide-line">
            {visible.map((branch) => {
              const isDefault =
                branch.isDefault ?? branch.name === defaultBranch;
              const owner = branchOwnerLabel(branch);
              const firstLine = branch.commit?.message.split("\n")[0];
              const mr = branch.mergeRequest;
              const hasMenu =
                !isDefault &&
                (canManageSettings ||
                  canDelete ||
                  (canWrite && mr?.state !== "opened"));

              return (
                <div
                  key={branch.name}
                  className="flex flex-col gap-3 px-5 py-4 transition-colors hover:bg-elevated/40 lg:flex-row lg:items-center lg:justify-between"
                >
                  <div className="min-w-0 flex-1 space-y-1.5">
                    <div className="flex flex-wrap items-center gap-2">
                      <Link
                        to={`${base}/repository?ref=${encodeURIComponent(branch.name)}`}
                        className="inline-flex max-w-full items-center gap-1.5 font-mono text-sm font-medium text-ink hover:text-accent"
                      >
                        <GitBranch
                          className="size-4 shrink-0 text-faint"
                          strokeWidth={1.5}
                        />
                        <span className="truncate">{branch.name}</span>
                      </Link>
                      {isDefault ? <Badge tone="accent">Default</Badge> : null}
                      {mr ? (
                        <Link to={`${base}/merge_requests/${mr.iid}`}>
                          <Badge
                            tone={mr.state === "opened" ? "green" : "blue"}
                          >
                            <GitPullRequest className="size-3" />!{mr.iid}{" "}
                            {mr.state === "opened"
                              ? mr.draft
                                ? "Draft"
                                : "Open MR"
                              : "Merged"}
                          </Badge>
                        </Link>
                      ) : null}
                    </div>

                    <div className="flex flex-wrap items-center gap-x-2.5 gap-y-1 text-[13px] text-muted">
                      <Link
                        to={`${base}/repository/commits/${branch.sha}`}
                        className="rounded border border-line bg-canvas px-1.5 py-0.5 font-mono text-xs tabular-nums text-muted hover:text-ink"
                      >
                        {branch.sha.slice(0, 8)}
                      </Link>
                      {firstLine ? (
                        <Link
                          to={`${base}/repository/commits/${branch.sha}`}
                          className="min-w-0 truncate text-muted hover:text-ink"
                        >
                          {firstLine}
                        </Link>
                      ) : null}
                    </div>

                    <div className="flex flex-wrap items-center gap-2 text-xs text-faint">
                      {owner ? (
                        <span className="inline-flex items-center gap-1.5 text-muted">
                          <Avatar
                            name={owner.name}
                            src={owner.image}
                            className="size-5 text-[10px]"
                          />
                          <span className="font-medium text-ink">
                            {owner.name}
                          </span>
                          {owner.sub ? (
                            <span className="text-faint">{owner.sub}</span>
                          ) : null}
                        </span>
                      ) : null}
                      <span>·</span>
                      <span>
                        Updated{" "}
                        {relativeTime(
                          branch.commit?.committedAt ?? branch.updatedAt
                        )}
                      </span>
                    </div>
                  </div>

                  <div className="flex shrink-0 items-center gap-2">
                    {!isDefault ? (
                      <Button asChild variant="secondary">
                        <Link
                          to={`${base}/repository/compare?base=${encodeURIComponent(defaultBranch)}&head=${encodeURIComponent(branch.name)}`}
                        >
                          <GitCompareArrows
                            className="size-4"
                            strokeWidth={1.5}
                          />
                          Compare
                        </Link>
                      </Button>
                    ) : null}

                    {hasMenu ? (
                      <DropdownMenu>
                        <DropdownMenuTrigger asChild>
                          <Button
                            type="button"
                            variant="ghost"
                            size="icon"
                            aria-label={`Actions for branch ${branch.name}`}
                          >
                            <MoreHorizontal
                              className="size-4"
                              strokeWidth={1.5}
                            />
                          </Button>
                        </DropdownMenuTrigger>
                        <DropdownMenuContent align="end">
                          {canWrite && mr?.state !== "opened" ? (
                            <DropdownMenuItem asChild>
                              <Link
                                to={`${base}/merge_requests/new?source=${encodeURIComponent(branch.name)}&target=${encodeURIComponent(defaultBranch)}`}
                              >
                                <GitPullRequest
                                  className="size-4"
                                  strokeWidth={1.5}
                                />
                                New merge request
                              </Link>
                            </DropdownMenuItem>
                          ) : null}
                          {canManageSettings ? (
                            <DropdownMenuItem
                              disabled={setDefault.isPending}
                              onSelect={() => {
                                void confirm({
                                  title: `Set "${branch.name}" as default branch?`,
                                  description: `New clones, file browsing, and merge requests will target "${branch.name}" by default.`,
                                  confirmLabel: "Set as default",
                                }).then((accepted) => {
                                  if (accepted) setDefault.mutate(branch.name);
                                });
                              }}
                            >
                              <Check className="size-4" strokeWidth={1.5} />
                              Set as default
                            </DropdownMenuItem>
                          ) : null}
                          {canDelete ? (
                            <>
                              <DropdownMenuSeparator />
                              <DropdownMenuItem
                                disabled={deleteBranch.isPending}
                                className="text-red data-[highlighted]:bg-red-soft"
                                onSelect={() => {
                                  void confirm({
                                    title: `Delete branch "${branch.name}"?`,
                                    description:
                                      "This permanently removes the branch from the repository. Commits already merged elsewhere remain intact.",
                                    confirmLabel: "Delete branch",
                                    tone: "danger",
                                  }).then((accepted) => {
                                    if (accepted)
                                      deleteBranch.mutate(branch.name);
                                  });
                                }}
                              >
                                <Trash2 className="size-4" strokeWidth={1.5} />
                                Delete branch
                              </DropdownMenuItem>
                            </>
                          ) : null}
                        </DropdownMenuContent>
                      </DropdownMenu>
                    ) : null}
                  </div>
                </div>
              );
            })}
          </div>
        </div>
      )}

      <Dialog open={createOpen} onOpenChange={setCreateOpen}>
        <DialogContent>
          <DialogHeader>
            <DialogTitle>Create branch</DialogTitle>
            <DialogDescription>
              Branch from an existing ref in this repository
            </DialogDescription>
          </DialogHeader>
          <form onSubmit={submitCreate} className="space-y-4">
            <div className="space-y-1.5">
              <Label htmlFor="new-branch-name">Branch name</Label>
              <Input
                id="new-branch-name"
                autoFocus
                required
                maxLength={255}
                value={newName}
                onChange={(event) => setNewName(event.target.value)}
                placeholder="feature/my-change"
                className="font-mono text-sm"
              />
            </div>
            <div className="space-y-1.5">
              <Label htmlFor="new-branch-from">Create from</Label>
              <Select
                id="new-branch-from"
                value={fromRef}
                onChange={(event) => setFromRef(event.target.value)}
                className="font-mono text-sm"
              >
                {branches.map((branch) => (
                  <option key={branch.name} value={branch.name}>
                    {branch.name}
                  </option>
                ))}
              </Select>
            </div>
            <DialogFooter>
              <Button
                type="button"
                variant="ghost"
                onClick={() => setCreateOpen(false)}
              >
                Cancel
              </Button>
              <Button
                type="submit"
                variant="primary"
                disabled={createBranch.isPending || !newName.trim()}
              >
                {createBranch.isPending ? (
                  <Loader2 className="size-4 animate-spin" />
                ) : (
                  <GitBranch className="size-4" strokeWidth={1.5} />
                )}
                Create branch
              </Button>
            </DialogFooter>
          </form>
        </DialogContent>
      </Dialog>
    </div>
  );
}
