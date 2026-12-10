import { useMutation, useQueryClient } from "@tanstack/react-query";
import {
  Check,
  GitBranch,
  GitCompareArrows,
  GitPullRequest,
  Loader2,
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
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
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
      toast.success("Branches refreshed");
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
    <div className="space-y-4">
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
              size="sm"
              disabled={refreshRefs.isPending}
              onClick={() => refreshRefs.mutate()}
            >
              {refreshRefs.isPending ? (
                <Loader2 className="size-3.5 animate-spin" />
              ) : (
                <RefreshCw className="size-3.5" strokeWidth={1.5} />
              )}
              Sync branches
            </Button>
          ) : null}
          {canWrite && branches.length > 0 ? (
            <Button
              type="button"
              variant="primary"
              size="sm"
              onClick={openCreateDialog}
            >
              <Plus className="size-4" strokeWidth={1.5} />
              New branch
            </Button>
          ) : null}
        </div>
      </div>

      <header className="flex flex-col gap-3 sm:flex-row sm:items-center sm:justify-between">
        <div className="flex items-baseline gap-2.5">
          <h1 className="text-lg font-medium text-ink">Branches</h1>
          <span className="font-mono text-xs tabular-nums text-faint">
            {branches.length} total
          </span>
        </div>
        {branches.length > 0 ? (
          <div className="relative w-full sm:w-72">
            <Search
              className="pointer-events-none absolute left-3 top-1/2 size-4 -translate-y-1/2 text-faint"
              strokeWidth={1.5}
            />
            <Input
              value={filter}
              onChange={(event) => setFilter(event.target.value)}
              placeholder="Filter branches or authors"
              className="pl-9 pr-8"
              aria-label="Filter branches"
            />
            {filter ? (
              <button
                type="button"
                onClick={() => setFilter("")}
                aria-label="Clear filter"
                className="absolute right-2.5 top-1/2 -translate-y-1/2 rounded p-0.5 text-faint hover:text-ink"
              >
                <X className="size-3.5" />
              </button>
            ) : null}
          </div>
        ) : null}
      </header>

      {branchesQuery.isLoading ? (
        <div className="space-y-2">
          {[1, 2, 3].map((key) => (
            <div key={key} className="h-20 rounded-xl bg-elevated" />
          ))}
        </div>
      ) : branchesQuery.error ? (
        <div className="rounded-xl border border-dashed border-line px-6 py-16 text-center">
          <p className="text-sm font-semibold">Could not load branches</p>
          <p className="mt-1 text-[13px] text-muted">
            {errorMessage(branchesQuery.error)}
          </p>
        </div>
      ) : branches.length === 0 ? (
        <EmptyState
          icon={GitBranch}
          title="No branches yet"
          description="Push an initial commit using a write credential from the Clone dialog to create the first branch."
        />
      ) : visible.length === 0 ? (
        <div className="rounded-xl border border-dashed border-line px-6 py-14 text-center">
          <p className="text-sm font-medium">No branches match "{filter}"</p>
          <Button
            type="button"
            variant="secondary"
            size="sm"
            className="mt-3"
            onClick={() => setFilter("")}
          >
            Clear filter
          </Button>
        </div>
      ) : (
        <div className="overflow-hidden rounded-xl border border-line bg-surface shadow-card">
          <div className="divide-y divide-line">
            {visible.map((branch) => {
              const isDefault =
                branch.isDefault ?? branch.name === defaultBranch;
              const owner = branchOwnerLabel(branch);
              const firstLine = branch.commit?.message.split("\n")[0];
              const mr = branch.mergeRequest;

              return (
                <div
                  key={branch.name}
                  className="flex flex-col gap-3 px-4 py-3.5 transition-colors hover:bg-elevated/40 lg:flex-row lg:items-center lg:justify-between"
                >
                  <div className="min-w-0 flex-1 space-y-1.5">
                    <div className="flex flex-wrap items-center gap-2">
                      <Link
                        to={`${base}/repository?ref=${encodeURIComponent(branch.name)}`}
                        className="inline-flex max-w-full items-center gap-1.5 font-mono text-[13px] font-medium text-ink hover:text-accent"
                      >
                        <GitBranch
                          className="size-3.5 shrink-0 text-faint"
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

                    <div className="flex flex-wrap items-center gap-x-3 gap-y-1 text-xs text-muted">
                      <Link
                        to={`${base}/repository/commits/${branch.sha}`}
                        className="rounded border border-line bg-canvas px-1.5 py-0.5 font-mono text-[11px] tabular-nums text-muted hover:text-ink"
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

                    <div className="flex flex-wrap items-center gap-2 text-[11px] text-faint">
                      {owner ? (
                        <span className="inline-flex items-center gap-1.5 text-muted">
                          <Avatar
                            name={owner.name}
                            src={owner.image}
                            className="size-4 text-[9px]"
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
                        updated{" "}
                        {relativeTime(
                          branch.commit?.committedAt ?? branch.updatedAt
                        )}
                      </span>
                    </div>
                  </div>

                  <div className="flex shrink-0 flex-wrap items-center gap-1.5">
                    {!isDefault ? (
                      <Button asChild variant="secondary" size="sm">
                        <Link
                          to={`${base}/repository/compare?base=${encodeURIComponent(defaultBranch)}&head=${encodeURIComponent(branch.name)}`}
                        >
                          <GitCompareArrows className="size-3.5" />
                          Compare
                        </Link>
                      </Button>
                    ) : null}
                    {!isDefault && canWrite && mr?.state !== "opened" ? (
                      <Button asChild variant="secondary" size="sm">
                        <Link
                          to={`${base}/merge_requests/new?source=${encodeURIComponent(branch.name)}&target=${encodeURIComponent(defaultBranch)}`}
                        >
                          <GitPullRequest className="size-3.5" />
                          New MR
                        </Link>
                      </Button>
                    ) : null}
                    {!isDefault && canManageSettings ? (
                      <Button
                        type="button"
                        variant="ghost"
                        size="sm"
                        disabled={setDefault.isPending}
                        onClick={() => {
                          void confirm({
                            title: `Set "${branch.name}" as default branch?`,
                            description: `New clones, file browsing, and merge requests will target "${branch.name}" by default.`,
                            confirmLabel: "Set as default",
                          }).then((accepted) => {
                            if (accepted) setDefault.mutate(branch.name);
                          });
                        }}
                      >
                        <Check className="size-3.5" />
                        Set default
                      </Button>
                    ) : null}
                    {!isDefault && canDelete ? (
                      <Button
                        type="button"
                        variant="ghost"
                        size="icon-sm"
                        aria-label={`Delete branch ${branch.name}`}
                        disabled={deleteBranch.isPending}
                        className="text-muted hover:text-red"
                        onClick={() => {
                          void confirm({
                            title: `Delete branch "${branch.name}"?`,
                            description:
                              "This permanently removes the branch from the Git repository. Commits already merged elsewhere remain intact.",
                            confirmLabel: "Delete branch",
                            tone: "danger",
                          }).then((accepted) => {
                            if (accepted) deleteBranch.mutate(branch.name);
                          });
                        }}
                      >
                        <Trash2 className="size-3.5" />
                      </Button>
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
              Create a new branch from an existing branch in this repository.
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
                className="font-mono text-[13px]"
              />
            </div>
            <div className="space-y-1.5">
              <Label htmlFor="new-branch-from">Create from</Label>
              <select
                id="new-branch-from"
                value={fromRef}
                onChange={(event) => setFromRef(event.target.value)}
                className="h-9 w-full rounded-md border border-line bg-surface px-3 font-mono text-[12px]"
              >
                {branches.map((branch) => (
                  <option key={branch.name} value={branch.name}>
                    {branch.name}
                  </option>
                ))}
              </select>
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
                  <GitBranch className="size-4" />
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
