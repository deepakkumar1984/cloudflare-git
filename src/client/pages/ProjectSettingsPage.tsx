import { useMutation, useQueryClient } from "@tanstack/react-query";
import {
  Archive,
  ArchiveRestore,
  Check,
  ChevronDown,
  Clipboard,
  GitBranch,
  Loader2,
  RefreshCw,
  ShieldAlert,
  Trash2,
} from "lucide-react";
import { useEffect, useState, type FormEvent } from "react";
import { Link, useNavigate, useParams } from "react-router-dom";
import { toast } from "sonner";
import { useConfirm } from "@/components/ConfirmDialog";
import { ErrorState } from "@/components/FeedbackState";
import { PageHeader } from "@/components/PageHeader";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import {
  Card,
  CardContent,
  CardDescription,
  CardHeader,
  CardTitle,
} from "@/components/ui/card";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { Select } from "@/components/ui/select";
import { Textarea } from "@/components/ui/textarea";
import { api, errorMessage } from "@/lib/api";
import { useProjectImport, useRepository } from "@/lib/queries";
import { GIT_PROVIDER_LABELS } from "@shared/constants";
import type { ProjectImportSummary } from "@/lib/types";
import { cn, copyText, formatProvisioningState, capitalize } from "@/lib/utils";
import { useProjectContext } from "./ProjectLayout";

export function ProjectSettingsPage() {
  const { groupSlug = "", projectSlug = "" } = useParams();
  const navigate = useNavigate();
  const confirm = useConfirm();
  const data = useProjectContext();
  const queryClient = useQueryClient();
  const project = data.project;
  const projectImport = useProjectImport(groupSlug, projectSlug);
  const repository = useRepository(groupSlug, projectSlug);
  const branches = repository.data?.branches ?? [];
  const [name, setName] = useState(project.name);
  const [description, setDescription] = useState(project.description);
  const [visibility, setVisibility] = useState<"private" | "internal">(
    project.visibility
  );
  const [defaultBranch, setDefaultBranch] = useState(project.defaultBranch);
  const [reimportBranch, setReimportBranch] = useState("");
  const [reimportDepth, setReimportDepth] = useState("1");
  const [showImportOptions, setShowImportOptions] = useState(false);
  const [copied, setCopied] = useState(false);

  useEffect(() => {
    const latest = projectImport.data?.import;
    if (latest) {
      setReimportDepth(latest.depth ? String(latest.depth) : "1");
    }
  }, [projectImport.data?.import?.id]);

  useEffect(() => {
    setName(project.name);
    setDescription(project.description);
    setVisibility(project.visibility);
    setDefaultBranch(project.defaultBranch);
  }, [project]);

  async function refresh() {
    await Promise.all([
      queryClient.invalidateQueries({
        queryKey: ["project", groupSlug, projectSlug],
      }),
      queryClient.invalidateQueries({ queryKey: ["group", groupSlug] }),
    ]);
  }

  const save = useMutation({
    mutationFn: () =>
      api.patch(`/groups/${groupSlug}/projects/${projectSlug}`, {
        name,
        description,
        visibility,
        defaultBranch,
      }),
    onSuccess: async () => {
      toast.success("Project updated");
      await refresh();
    },
    onError: (error) => toast.error(errorMessage(error)),
  });

  const archive = useMutation({
    mutationFn: () =>
      api.post(`/groups/${groupSlug}/projects/${projectSlug}/archive`),
    onSuccess: async () => {
      toast.success("Project archived");
      await refresh();
    },
    onError: (error) => toast.error(errorMessage(error)),
  });

  const remove = useMutation({
    mutationFn: () =>
      api.delete(`/groups/${groupSlug}/projects/${projectSlug}`),
    onSuccess: async () => {
      toast.success("Project deleted");
      await queryClient.invalidateQueries({ queryKey: ["group", groupSlug] });
      navigate(`/groups/${groupSlug}`);
    },
    onError: (error) => toast.error(errorMessage(error)),
  });

  const unarchive = useMutation({
    mutationFn: () =>
      api.post(`/groups/${groupSlug}/projects/${projectSlug}/unarchive`),
    onSuccess: async () => {
      toast.success("Project restored");
      await refresh();
    },
    onError: (error) => toast.error(errorMessage(error)),
  });

  useEffect(() => {
    if (projectImport.data?.import?.status !== "ready") return;
    void queryClient.invalidateQueries({
      queryKey: ["project", groupSlug, projectSlug],
    });
    void queryClient.invalidateQueries({
      queryKey: ["repository", groupSlug, projectSlug],
    });
  }, [projectImport.data?.import?.status, groupSlug, projectSlug, queryClient]);

  const refreshRefs = useMutation({
    mutationFn: () =>
      api.post(
        `/groups/${groupSlug}/projects/${projectSlug}/repository/refresh`
      ),
    onSuccess: async () => {
      toast.success("Branches and tags refreshed");
      await Promise.all([
        refresh(),
        queryClient.invalidateQueries({
          queryKey: ["repository", groupSlug, projectSlug],
        }),
      ]);
    },
    onError: (error) => toast.error(errorMessage(error)),
  });

  const reimport = useMutation({
    mutationFn: () =>
      api.post<{ import: ProjectImportSummary }>(
        `/groups/${groupSlug}/projects/${projectSlug}/import/retry`,
        {
          ...(reimportBranch.trim() ? { branch: reimportBranch.trim() } : {}),
          ...(reimportDepth.trim() ? { depth: Number(reimportDepth) } : {}),
        }
      ),
    onSuccess: async () => {
      toast.success("Re-import started");
      await Promise.all([
        refresh(),
        queryClient.invalidateQueries({
          queryKey: ["project", groupSlug, projectSlug, "import"],
        }),
      ]);
    },
    onError: (error) => toast.error(errorMessage(error)),
  });

  const imported = projectImport.data?.import ?? null;
  const importActive =
    imported?.status === "pending" || imported?.status === "importing";

  async function copyRemote() {
    if (!project.artifactsRemote) return;
    await copyText(project.artifactsRemote);
    setCopied(true);
    window.setTimeout(() => setCopied(false), 1500);
  }

  if (!data.canManageSettings) {
    return (
      <ErrorState
        title="Maintainer access required"
        description="Ask a project owner or group owner for access to settings."
        action={
          <Button asChild variant="secondary">
            <Link to={`/groups/${groupSlug}/${projectSlug}`}>
              Back to project
            </Link>
          </Button>
        }
      />
    );
  }

  return (
    <div className="space-y-6">
      <PageHeader
        title="Project settings"
        description="Configure repository metadata, imports, and lifecycle controls"
      />

      <div className="grid gap-6 xl:grid-cols-[minmax(0,1.2fr)_minmax(360px,0.9fr)]">
        <div className="space-y-5">
          <Card className="h-fit">
            <CardHeader>
              <CardTitle>General</CardTitle>
              <CardDescription>
                Basic project details and branch defaults
              </CardDescription>
            </CardHeader>
            <CardContent>
              <form
                onSubmit={(event: FormEvent) => {
                  event.preventDefault();
                  save.mutate();
                }}
                className="space-y-4"
              >
                <div className="grid gap-4 sm:grid-cols-2">
                  <div className="space-y-1.5">
                    <Label htmlFor="project-name">Name</Label>
                    <Input
                      id="project-name"
                      value={name}
                      onChange={(event) => setName(event.target.value)}
                      required
                    />
                  </div>
                  <div className="space-y-1.5">
                    <Label htmlFor="project-path">URL path</Label>
                    <Input
                      id="project-path"
                      value={`${groupSlug}/${projectSlug}`}
                      disabled
                      className="font-mono text-xs"
                    />
                  </div>
                </div>

                <div className="space-y-1.5">
                  <Label htmlFor="project-description">Description</Label>
                  <Textarea
                    id="project-description"
                    value={description}
                    onChange={(event) => setDescription(event.target.value)}
                    rows={3}
                    className="min-h-20"
                  />
                </div>

                <div className="grid gap-4 sm:grid-cols-2">
                  <div className="space-y-1.5">
                    <Label htmlFor="project-visibility">Visibility</Label>
                    <Select
                      id="project-visibility"
                      value={visibility}
                      onChange={(event) =>
                        setVisibility(
                          event.target.value as "private" | "internal"
                        )
                      }
                    >
                      <option value="private">Private</option>
                      <option
                        value="internal"
                        disabled={data.group.visibility === "private"}
                      >
                        Internal
                      </option>
                    </Select>
                  </div>
                  <div className="space-y-1.5">
                    <Label htmlFor="default-branch">Default branch</Label>
                    {branches.length > 0 ? (
                      <div className="relative">
                        <GitBranch
                          className="pointer-events-none absolute left-3.5 top-1/2 z-10 size-4 -translate-y-1/2 text-faint"
                          strokeWidth={1.5}
                        />
                        <Select
                          id="default-branch"
                          value={defaultBranch}
                          onChange={(event) =>
                            setDefaultBranch(event.target.value)
                          }
                          className="pl-10 font-mono text-xs"
                        >
                          {!branches.some((b) => b.name === defaultBranch) ? (
                            <option value={defaultBranch}>
                              {defaultBranch}
                            </option>
                          ) : null}
                          {branches.map((branch) => (
                            <option key={branch.name} value={branch.name}>
                              {branch.name}
                            </option>
                          ))}
                        </Select>
                      </div>
                    ) : (
                      <div className="relative">
                        <GitBranch
                          className="pointer-events-none absolute left-3.5 top-1/2 size-4 -translate-y-1/2 text-faint"
                          strokeWidth={1.5}
                        />
                        <Input
                          id="default-branch"
                          value={defaultBranch}
                          onChange={(event) =>
                            setDefaultBranch(event.target.value)
                          }
                          className="pl-10 font-mono text-xs"
                        />
                      </div>
                    )}
                  </div>
                </div>

                <div className="flex items-center justify-between gap-3 border-t border-line pt-4">
                  <p className="text-xs text-faint">
                    Project paths are fixed after creation
                  </p>
                  <Button
                    type="submit"
                    variant="primary"
                    disabled={save.isPending}
                  >
                    {save.isPending ? (
                      <Loader2 className="size-4 animate-spin" />
                    ) : null}
                    Save changes
                  </Button>
                </div>
              </form>
            </CardContent>
          </Card>

          <Card className="border-red/25">
            <CardHeader className="py-3.5">
              <CardTitle className="flex items-center gap-2 text-red">
                <ShieldAlert className="size-4" strokeWidth={1.5} />
                Danger zone
              </CardTitle>
            </CardHeader>
            <CardContent className="divide-y divide-line p-0">
              <div className="flex items-center justify-between gap-4 px-6 py-3.5">
                <div className="min-w-0">
                  <p className="text-sm font-medium text-ink">
                    {project.archivedAt ? "Restore project" : "Archive project"}
                  </p>
                  <p className="text-xs text-muted">
                    {project.archivedAt
                      ? "Re-enable edits, pushes, and issue tracking"
                      : "Make this project read-only without deleting data"}
                  </p>
                </div>
                {project.archivedAt ? (
                  <Button
                    variant="secondary"
                    className="shrink-0"
                    onClick={() => unarchive.mutate()}
                    disabled={unarchive.isPending}
                  >
                    {unarchive.isPending ? (
                      <Loader2 className="size-4 animate-spin" />
                    ) : (
                      <ArchiveRestore className="size-4" strokeWidth={1.5} />
                    )}
                    Restore
                  </Button>
                ) : (
                  <Button
                    variant="secondary"
                    className="shrink-0 border-red/30 text-red hover:bg-red-soft"
                    onClick={() => {
                      void confirm({
                        title: "Archive this project?",
                        description:
                          "The project becomes read-only. The Git repository and collaboration data stay.",
                        confirmLabel: "Archive project",
                        tone: "danger",
                      }).then((accepted) => {
                        if (accepted) archive.mutate();
                      });
                    }}
                    disabled={archive.isPending}
                  >
                    {archive.isPending ? (
                      <Loader2 className="size-4 animate-spin" />
                    ) : (
                      <Archive className="size-4" strokeWidth={1.5} />
                    )}
                    Archive
                  </Button>
                )}
              </div>

              {data.canArchive ? (
                <div className="flex items-center justify-between gap-4 px-6 py-3.5">
                  <div className="min-w-0">
                    <p className="text-sm font-medium text-ink">
                      Delete project
                    </p>
                    <p className="text-xs text-muted">
                      Permanently remove the repository, issues, and reviews
                    </p>
                  </div>
                  <Button
                    variant="danger"
                    className="shrink-0"
                    disabled={remove.isPending}
                    onClick={() => {
                      void confirm({
                        title: `Delete ${project.name}?`,
                        description:
                          "This cannot be undone. The project path and Git history stored here are permanently removed.",
                        confirmLabel: "Delete project",
                        tone: "danger",
                        match: project.slug,
                      }).then((accepted) => {
                        if (accepted) remove.mutate();
                      });
                    }}
                  >
                    {remove.isPending ? (
                      <Loader2 className="size-4 animate-spin" />
                    ) : (
                      <Trash2 className="size-4" strokeWidth={1.5} />
                    )}
                    Delete
                  </Button>
                </div>
              ) : null}
            </CardContent>
          </Card>
        </div>

        <div className="space-y-5">
          <Card>
            <CardHeader className="flex flex-row items-center justify-between gap-3 py-4">
              <CardTitle>Repository storage</CardTitle>
              <Badge
                tone={
                  project.provisioningState === "ready" ? "green" : "accent"
                }
              >
                {formatProvisioningState(project.provisioningState)}
              </Badge>
            </CardHeader>
            <CardContent className="space-y-4">
              <div className="flex items-center gap-1.5 rounded-lg border border-line bg-canvas pl-3 pr-1">
                <code className="min-w-0 flex-1 truncate py-2 font-mono text-xs text-muted">
                  {project.artifactsRemote || "Not provisioned"}
                </code>
                {project.artifactsRemote ? (
                  <button
                    type="button"
                    onClick={copyRemote}
                    aria-label="Copy remote URL"
                    className="flex size-10 shrink-0 items-center justify-center rounded-md text-muted hover:bg-surface hover:text-ink"
                  >
                    {copied ? (
                      <Check className="size-4 text-green" strokeWidth={1.5} />
                    ) : (
                      <Clipboard className="size-4" strokeWidth={1.5} />
                    )}
                  </button>
                ) : null}
              </div>

              {project.provisioningState === "ready" ? (
                <div className="flex items-center justify-between gap-3 border-t border-line pt-4">
                  <div className="min-w-0">
                    <p className="text-sm font-medium text-ink">
                      Refresh cached refs
                    </p>
                    <p className="text-xs text-muted">
                      Re-sync branches and tags if the repository view is stale
                    </p>
                  </div>
                  <Button
                    variant="secondary"
                    className="shrink-0"
                    disabled={refreshRefs.isPending}
                    onClick={() => {
                      void confirm({
                        title: "Refresh branches and tags?",
                        description:
                          "Re-reads every branch and tag from Git storage. Missing refs are marked deleted, and open merge requests may update.",
                        confirmLabel: "Refresh refs",
                        tone: "danger",
                      }).then((accepted) => {
                        if (accepted) refreshRefs.mutate();
                      });
                    }}
                  >
                    {refreshRefs.isPending ? (
                      <Loader2 className="size-4 animate-spin" />
                    ) : (
                      <RefreshCw className="size-4" strokeWidth={1.5} />
                    )}
                    Refresh refs
                  </Button>
                </div>
              ) : null}
            </CardContent>
          </Card>

          {imported ? (
            <Card>
              <CardHeader className="flex flex-row items-center justify-between gap-3 py-4">
                <div className="min-w-0">
                  <CardTitle>Provider import</CardTitle>
                  <p className="mt-0.5 truncate text-xs text-muted">
                    {GIT_PROVIDER_LABELS[imported.provider]} ·{" "}
                    <span className="font-mono">{imported.externalRepo}</span>
                  </p>
                </div>
                <Badge
                  tone={
                    imported.status === "ready"
                      ? "green"
                      : imported.status === "failed"
                        ? "red"
                        : "accent"
                  }
                >
                  {capitalize(imported.status)}
                </Badge>
              </CardHeader>
              <CardContent className="space-y-4">
                <dl className="grid grid-cols-3 gap-2.5 text-xs">
                  <div className="rounded-lg border border-line bg-canvas px-3 py-2">
                    <dt className="text-faint">Access</dt>
                    <dd className="mt-0.5 font-medium text-ink">
                      {imported.repositoryPrivate ? "Private" : "Public"}
                    </dd>
                  </div>
                  <div className="rounded-lg border border-line bg-canvas px-3 py-2">
                    <dt className="text-faint">Branch</dt>
                    <dd className="mt-0.5 truncate font-mono text-ink">
                      {imported.branch || "All refs"}
                    </dd>
                  </div>
                  <div className="rounded-lg border border-line bg-canvas px-3 py-2">
                    <dt className="text-faint">Depth</dt>
                    <dd className="mt-0.5 font-mono text-ink">
                      {imported.depth ? `${imported.depth}` : "Full"}
                    </dd>
                  </div>
                </dl>

                {imported.error ? (
                  <p className="rounded-lg border border-red/20 bg-red-soft px-3.5 py-2.5 text-xs leading-5 text-red">
                    {imported.error}
                  </p>
                ) : null}

                {importActive ? (
                  <p className="flex items-center gap-2 text-xs text-muted">
                    <Loader2 className="size-4 animate-spin" />
                    Importing repository history. This page updates
                    automatically.
                  </p>
                ) : null}

                <div className="rounded-xl border border-line bg-canvas/50">
                  <button
                    type="button"
                    onClick={() => setShowImportOptions((openNow) => !openNow)}
                    className="flex min-h-10 w-full items-center justify-between px-3.5 text-xs font-medium text-muted hover:text-ink"
                  >
                    <span>Re-import options</span>
                    <ChevronDown
                      className={cn(
                        "size-4 transition-transform",
                        showImportOptions && "rotate-180"
                      )}
                      strokeWidth={1.5}
                    />
                  </button>
                  {showImportOptions ? (
                    <div className="grid gap-3 border-t border-line p-3.5 sm:grid-cols-2">
                      <div className="space-y-1.5">
                        <Label htmlFor="reimport-branch">Branch</Label>
                        <Input
                          id="reimport-branch"
                          value={reimportBranch}
                          onChange={(event) =>
                            setReimportBranch(event.target.value)
                          }
                          placeholder={imported.branch || "Provider default"}
                          className="font-mono text-xs"
                          disabled={importActive}
                        />
                      </div>
                      <div className="space-y-1.5">
                        <Label htmlFor="reimport-depth">History depth</Label>
                        <Input
                          id="reimport-depth"
                          type="number"
                          min={1}
                          max={10_000}
                          value={reimportDepth}
                          onChange={(event) =>
                            setReimportDepth(event.target.value)
                          }
                          placeholder="1"
                          disabled={importActive}
                        />
                      </div>
                    </div>
                  ) : null}
                </div>

                <div className="flex items-center justify-between gap-3 border-t border-line pt-4">
                  <p className="text-xs leading-5 text-muted">
                    Replaces the repository with a fresh copy and revokes clone
                    tokens.
                  </p>
                  <Button
                    type="button"
                    variant="secondary"
                    className="shrink-0"
                    disabled={
                      reimport.isPending ||
                      importActive ||
                      !projectImport.data?.canReimport
                    }
                    onClick={() => {
                      void confirm({
                        title: "Re-import this repository?",
                        description:
                          "This replaces the repository with a fresh copy, closes open merge requests, revokes clone credentials, and changes the Git remote.",
                        confirmLabel: "Re-import",
                        tone: "danger",
                      }).then((accepted) => {
                        if (accepted) reimport.mutate();
                      });
                    }}
                  >
                    {reimport.isPending ? (
                      <Loader2 className="size-4 animate-spin" />
                    ) : (
                      <RefreshCw className="size-4" strokeWidth={1.5} />
                    )}
                    Re-import from provider
                  </Button>
                </div>
              </CardContent>
            </Card>
          ) : null}
        </div>
      </div>
    </div>
  );
}
