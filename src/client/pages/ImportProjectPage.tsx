import { useMutation, useQueryClient } from "@tanstack/react-query";
import {
  ArrowLeft,
  Check,
  ChevronLeft,
  ChevronRight,
  GitBranch,
  GitFork,
  Globe,
  KeyRound,
  Link2,
  Loader2,
  Lock,
  Search,
  Unplug,
  Users,
  X,
} from "lucide-react";
import { useState, type FormEvent } from "react";
import { Link, useNavigate, useParams } from "react-router-dom";
import { toast } from "sonner";
import { useConfirm } from "@/components/ConfirmDialog";
import { Button } from "@/components/ui/button";
import { Card, CardContent, CardHeader, CardTitle } from "@/components/ui/card";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { Textarea } from "@/components/ui/textarea";
import { api, errorMessage } from "@/lib/api";
import {
  useGroup,
  useMe,
  useProviderConnections,
  useProviderRepositories,
} from "@/lib/queries";
import type {
  ProjectImportCreatedResponse,
  ProviderConnection,
  ProviderRepository,
} from "@/lib/types";
import { GIT_PROVIDER_LABELS, type GitProvider } from "@shared/constants";
import { cn, relativeTime, slugPreview } from "@/lib/utils";

const TOKEN_HELP: Record<GitProvider, string> = {
  github:
    "Use a classic token with repo scope, or a fine-grained token with Contents: Read access.",
  gitlab:
    "Use a personal access token with read_api and read_repository scopes.",
};

function providerDescription(provider: GitProvider): string {
  return provider === "github"
    ? "Connect a GitHub account to list repositories and import private or public projects."
    : "Connect a GitLab account to list projects, including nested groups, and import them.";
}

interface ParsedImportUrl {
  provider: GitProvider | null;
  displayPath: string;
  repoName: string;
}

function parseImportUrl(value: string): ParsedImportUrl | null {
  const trimmed = value.trim();
  if (!trimmed) return null;
  let url: URL;
  try {
    url = new URL(trimmed);
  } catch {
    return null;
  }
  if (url.protocol !== "https:" || url.username || url.password) return null;
  let segments: string[];
  try {
    segments = url.pathname
      .split("/")
      .filter(Boolean)
      .map((segment) => decodeURIComponent(segment));
  } catch {
    return null;
  }
  if (segments.length < 2 || segments.includes("-")) return null;
  const provider: GitProvider | null =
    url.hostname === "github.com"
      ? "github"
      : url.hostname === "gitlab.com"
        ? "gitlab"
        : null;
  if (provider === "github" && segments.length !== 2) return null;
  const repoName = segments.at(-1)!.replace(/\.git$/i, "");
  if (!repoName) return null;
  segments[segments.length - 1] = repoName;
  return {
    provider,
    displayPath: segments.join("/"),
    repoName,
  };
}

export function ImportProjectPage() {
  const confirm = useConfirm();
  const { groupSlug = "" } = useParams();
  const navigate = useNavigate();
  const queryClient = useQueryClient();
  const { data, isLoading, error } = useGroup(groupSlug);
  const me = useMe();
  const connections = useProviderConnections();

  const [sourceMode, setSourceMode] = useState<"url" | "browse">("url");
  const [provider, setProvider] = useState<GitProvider>("github");
  const [token, setToken] = useState("");
  const [page, setPage] = useState(1);
  const [filter, setFilter] = useState("");
  const [selected, setSelected] = useState<ProviderRepository | null>(null);
  const [sourceUrl, setSourceUrl] = useState("");
  const [repositoryVisibility, setRepositoryVisibility] = useState<
    "public" | "private"
  >("public");
  const [urlToken, setUrlToken] = useState("");
  const [name, setName] = useState("");
  const [slug, setSlug] = useState("");
  const [slugTouched, setSlugTouched] = useState(false);
  const [description, setDescription] = useState("");
  const [visibility, setVisibility] = useState<"private" | "internal">(
    "private"
  );
  const [branch, setBranch] = useState("");
  // Full-history imports of large repositories can exceed the Artifacts
  // import memory budget, so shallow is the safe default.
  const [depth, setDepth] = useState("1");
  const parsedUrl = parseImportUrl(sourceUrl);
  const urlProvider = parsedUrl?.provider ?? null;
  const urlConnection = connections.data?.connections.find(
    (item) => item.provider === urlProvider
  );
  const canEditProject =
    sourceMode === "browse" ? Boolean(selected) : Boolean(parsedUrl);
  const canSubmit =
    canEditProject &&
    (sourceMode === "browse" ||
      repositoryVisibility === "public" ||
      Boolean(urlProvider && urlConnection));

  const connection = connections.data?.connections.find(
    (item) => item.provider === provider
  );
  const repositories = useProviderRepositories(
    provider,
    page,
    sourceMode === "browse" && Boolean(connection)
  );

  const connect = useMutation({
    mutationFn: () =>
      api.post<{ connection: ProviderConnection }>(
        `/integrations/${provider}/connect`,
        { token }
      ),
    onSuccess: async () => {
      setToken("");
      setPage(1);
      toast.success(`${GIT_PROVIDER_LABELS[provider]} connected`);
      await queryClient.invalidateQueries({ queryKey: ["integrations"] });
    },
    onError: (cause) => toast.error(errorMessage(cause)),
  });

  const disconnect = useMutation({
    mutationFn: () => api.delete(`/integrations/${provider}`),
    onSuccess: async () => {
      setSelected(null);
      setPage(1);
      toast.success(`${GIT_PROVIDER_LABELS[provider]} disconnected`);
      await queryClient.invalidateQueries({ queryKey: ["integrations"] });
    },
    onError: (cause) => toast.error(errorMessage(cause)),
  });

  const connectUrlProvider = useMutation({
    mutationFn: () => {
      if (!urlProvider) {
        throw new Error("Use a github.com or gitlab.com URL to connect");
      }
      return api.post<{ connection: ProviderConnection }>(
        `/integrations/${urlProvider}/connect`,
        { token: urlToken }
      );
    },
    onSuccess: async () => {
      setUrlToken("");
      toast.success("Provider connected");
      await queryClient.invalidateQueries({ queryKey: ["integrations"] });
    },
    onError: (cause) => toast.error(errorMessage(cause)),
  });

  const importRepo = useMutation({
    mutationFn: () => {
      const parsedDepth = depth.trim() ? Number(depth) : undefined;
      const common = {
        name,
        slug,
        description,
        visibility,
        ...(branch.trim() ? { branch: branch.trim() } : {}),
        ...(parsedDepth ? { depth: parsedDepth } : {}),
      };
      if (sourceMode === "url") {
        if (!parsedUrl) throw new Error("Enter a valid repository URL first");
        return api.post<ProjectImportCreatedResponse>(
          `/groups/${groupSlug}/projects/import/url`,
          {
            ...common,
            sourceUrl: sourceUrl.trim(),
            repositoryVisibility,
          }
        );
      }
      if (!selected) throw new Error("Select a repository first");
      return api.post<ProjectImportCreatedResponse>(
        `/groups/${groupSlug}/projects/import`,
        {
          ...common,
          provider,
          externalRepo: selected.path,
        }
      );
    },
    onSuccess: async (result) => {
      await Promise.all([
        queryClient.invalidateQueries({ queryKey: ["group", groupSlug] }),
        queryClient.invalidateQueries({ queryKey: ["me"] }),
        queryClient.invalidateQueries({ queryKey: ["dashboard"] }),
      ]);
      if (result.import.status === "failed") {
        toast.error(result.import.error || "Repository import failed");
      } else {
        toast.success("Repository import started");
      }
      navigate(`/groups/${groupSlug}/${result.project.slug}`, {
        replace: true,
      });
    },
    onError: (cause) => toast.error(errorMessage(cause)),
  });

  function chooseSourceMode(mode: "url" | "browse") {
    setSourceMode(mode);
    if (mode === "url" && parsedUrl && !slugTouched) {
      setName(parsedUrl.repoName);
      setSlug(slugPreview(parsedUrl.repoName));
    }
  }

  function updateSourceUrl(value: string) {
    setSourceUrl(value);
    const parsed = parseImportUrl(value);
    if (parsed && !slugTouched) {
      setName(parsed.repoName);
      setSlug(slugPreview(parsed.repoName));
    }
  }

  function chooseProvider(next: GitProvider) {
    setProvider(next);
    setSelected(null);
    setFilter("");
    setPage(1);
  }

  function selectRepository(repository: ProviderRepository) {
    setSelected(repository);
    setName(repository.name);
    setSlug(slugPreview(repository.name));
    setSlugTouched(false);
    setBranch("");
    setDescription("");
    setDepth("1");
  }

  function submit(event: FormEvent) {
    event.preventDefault();
    if (!canSubmit) {
      toast.error(
        sourceMode === "url"
          ? "Enter a valid repository URL and choose access"
          : "Select a repository first"
      );
      return;
    }
    importRepo.mutate();
  }

  if (isLoading) {
    return (
      <div className="mx-auto w-full max-w-6xl space-y-5">
        <div className="h-8 w-48 rounded-lg bg-elevated" />
        <div className="h-[560px] rounded-xl bg-elevated" />
      </div>
    );
  }

  if (error || !data) {
    return (
      <div className="mx-auto w-full max-w-6xl rounded-xl border border-dashed border-line px-6 py-20 text-center">
        <p className="text-sm font-medium">Group not found</p>
        <Button asChild variant="secondary" className="mt-4">
          <Link to="/groups">Back to groups</Link>
        </Button>
      </div>
    );
  }

  const { group } = data;
  if (!group.canCreateProject) {
    return (
      <div className="mx-auto w-full max-w-6xl rounded-xl border border-dashed border-line px-6 py-20 text-center">
        <Lock className="mx-auto size-5 text-faint" strokeWidth={1.5} />
        <p className="mt-3 text-sm font-medium">
          You cannot import projects here
        </p>
        <p className="mt-1 text-[13px] text-muted">
          Ask a group owner or maintainer for access
        </p>
        <Button asChild variant="secondary" className="mt-4">
          <Link to={`/groups/${groupSlug}`}>Back to group</Link>
        </Button>
      </div>
    );
  }

  if (group.archivedAt) {
    return (
      <div className="mx-auto w-full max-w-6xl rounded-xl border border-dashed border-line px-6 py-20 text-center">
        <GitFork className="mx-auto size-5 text-faint" strokeWidth={1.5} />
        <p className="mt-3 text-sm font-medium">This group is archived</p>
        <p className="mt-1 text-[13px] text-muted">
          Unarchive the group before importing a repository
        </p>
        <Button asChild variant="secondary" className="mt-4">
          <Link to={`/groups/${groupSlug}`}>Back to group</Link>
        </Button>
      </div>
    );
  }

  const internalAllowed = group.visibility === "internal";
  const allRepositories = repositories.data?.repositories ?? [];
  const visibleRepositories = allRepositories.filter((repository) => {
    const needle = filter.trim().toLowerCase();
    return (
      needle.length === 0 ||
      repository.path.toLowerCase().includes(needle) ||
      repository.name.toLowerCase().includes(needle)
    );
  });
  const detailSource =
    sourceMode === "browse" ? selected?.path : parsedUrl?.displayPath;
  const isPrivateImport =
    sourceMode === "browse"
      ? Boolean(selected?.private)
      : repositoryVisibility === "private";

  const projectDetailsCard = (
    <Card className="h-fit lg:sticky lg:top-6">
      <CardHeader>
        <CardTitle>Project details</CardTitle>
        <p
          className="mt-1 h-5 truncate text-xs leading-5 text-muted"
          title={detailSource || undefined}
        >
          {detailSource
            ? `Importing ${detailSource}`
            : "Choose a repository or paste a URL"}
        </p>
      </CardHeader>
      <CardContent>
        <form onSubmit={submit} className="space-y-4">
          <div className="space-y-1.5">
            <Label htmlFor="import-name">Project name</Label>
            <Input
              id="import-name"
              required
              maxLength={100}
              disabled={!canEditProject}
              value={name}
              onChange={(event) => {
                const value = event.target.value;
                setName(value);
                if (!slugTouched) setSlug(slugPreview(value));
              }}
            />
          </div>
          <div className="space-y-1.5">
            <Label htmlFor="import-slug">Project path</Label>
            <Input
              id="import-slug"
              required
              disabled={!canEditProject}
              value={slug}
              onChange={(event) => {
                setSlugTouched(true);
                setSlug(slugPreview(event.target.value));
              }}
              className="font-mono text-[13px]"
              pattern="[a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?"
            />
            <p className="truncate font-mono text-xs text-faint">
              {group.slug}/{slug || "project"}
            </p>
          </div>
          <div className="space-y-1.5">
            <Label htmlFor="import-description">Description</Label>
            <Textarea
              id="import-description"
              rows={2}
              maxLength={2000}
              disabled={!canEditProject}
              value={description}
              onChange={(event) => setDescription(event.target.value)}
              placeholder="Optional summary"
              className="min-h-[72px]"
            />
          </div>
          <div className="grid grid-cols-2 gap-3">
            <div className="space-y-1.5">
              <Label htmlFor="import-branch">Branch (optional)</Label>
              <Input
                id="import-branch"
                disabled={!canEditProject}
                value={branch}
                onChange={(event) => setBranch(event.target.value)}
                placeholder={
                  (sourceMode === "browse" ? selected?.defaultBranch : null) ||
                  "all refs"
                }
                className="font-mono text-xs"
              />
            </div>
            <div className="space-y-1.5">
              <Label htmlFor="import-depth">History depth</Label>
              <Input
                id="import-depth"
                type="number"
                min={1}
                max={10_000}
                disabled={!canEditProject}
                value={depth}
                onChange={(event) => setDepth(event.target.value)}
                placeholder="1"
                className="font-mono text-xs tabular-nums"
              />
            </div>
          </div>
          <p className="text-xs leading-5 text-faint">
            Depth 1 copies the full source tree at the latest commit. Deeper
            history may hit Artifacts import limits.
          </p>

          <fieldset className="space-y-2">
            <legend className="text-[13px] font-medium text-ink">
              Visibility
            </legend>
            <div className="grid grid-cols-2 gap-2">
              {[
                {
                  value: "private" as const,
                  icon: Lock,
                  label: "Private",
                },
                {
                  value: "internal" as const,
                  icon: Users,
                  label: "Internal",
                },
              ].map((option) => (
                <button
                  key={option.value}
                  type="button"
                  disabled={
                    !canEditProject ||
                    (option.value === "internal" && !internalAllowed)
                  }
                  onClick={() => setVisibility(option.value)}
                  className={cn(
                    "flex h-9 items-center justify-center gap-2 rounded-lg border px-3 text-[13px] font-medium transition-colors disabled:opacity-45",
                    visibility === option.value
                      ? "border-accent bg-accent-soft text-accent-strong"
                      : "border-line bg-surface text-muted hover:border-line-strong hover:text-ink"
                  )}
                >
                  <option.icon className="size-4 shrink-0" strokeWidth={1.5} />
                  {option.label}
                </button>
              ))}
            </div>
          </fieldset>

          <div className="flex min-h-10 items-center gap-2 rounded-lg border border-line bg-canvas px-3 py-2 text-xs text-muted">
            {!canEditProject ? (
              <span>Select a repository to preview import method</span>
            ) : isPrivateImport ? (
              <>
                <Lock
                  className="size-3.5 shrink-0 text-faint"
                  strokeWidth={1.5}
                />
                <span className="truncate">
                  Private source via short-lived scoped import proxy
                </span>
              </>
            ) : (
              <>
                <Globe
                  className="size-3.5 shrink-0 text-faint"
                  strokeWidth={1.5}
                />
                <span className="truncate">
                  Public source imported directly by Artifacts
                </span>
              </>
            )}
          </div>

          <Button
            type="submit"
            variant="primary"
            className="w-full"
            disabled={!canSubmit || importRepo.isPending}
          >
            {importRepo.isPending ? (
              <Loader2 className="size-4 animate-spin" />
            ) : (
              <GitFork className="size-4" strokeWidth={1.5} />
            )}
            Import repository
          </Button>
        </form>
      </CardContent>
    </Card>
  );

  return (
    <div className="mx-auto w-full max-w-6xl space-y-5">
      <div>
        <Link
          to={`/groups/${groupSlug}`}
          className="inline-flex items-center gap-1.5 text-xs font-medium text-muted transition-colors hover:text-ink"
        >
          <ArrowLeft className="size-3.5" strokeWidth={1.5} />
          {group.name}
        </Link>

        <div className="mt-2 flex flex-wrap items-baseline gap-x-2.5 gap-y-1">
          <h1 className="text-xl font-medium tracking-[-0.015em] text-ink">
            Import repository
          </h1>
          <span className="font-mono text-xs text-faint">{group.slug}</span>
        </div>
      </div>

      {me.data?.artifactsFake ? (
        <div className="rounded-xl border border-accent/25 bg-accent-soft px-4 py-3 text-[13px] leading-5 text-accent-strong">
          <span className="font-medium">Demo Artifacts mode.</span> Imports
          create local placeholder files instead of fetching real source. Set{" "}
          <code className="font-mono text-xs">ARTIFACTS_FAKE=false</code> and
          re-import to load actual code.
        </div>
      ) : null}

      <div className="flex flex-wrap items-center justify-between gap-3">
        <div className="flex flex-wrap items-center gap-2">
          <div className="inline-flex rounded-lg border border-line bg-elevated p-0.5">
            {[
              { value: "url" as const, label: "Repository URL" },
              { value: "browse" as const, label: "Browse connected repos" },
            ].map((mode) => (
              <button
                key={mode.value}
                type="button"
                onClick={() => chooseSourceMode(mode.value)}
                className={cn(
                  "h-8 rounded-md px-3 text-[13px] font-medium transition-colors",
                  sourceMode === mode.value
                    ? "bg-surface text-ink shadow-card"
                    : "text-muted hover:text-ink"
                )}
              >
                {mode.label}
              </button>
            ))}
          </div>

          {sourceMode === "browse" ? (
            <div className="inline-flex rounded-lg border border-line bg-elevated p-0.5">
              {(["github", "gitlab"] as const).map((item) => (
                <button
                  key={item}
                  type="button"
                  onClick={() => chooseProvider(item)}
                  className={cn(
                    "h-8 rounded-md px-3 text-[13px] font-medium transition-colors",
                    provider === item
                      ? "bg-surface text-ink shadow-card"
                      : "text-muted hover:text-ink"
                  )}
                >
                  {GIT_PROVIDER_LABELS[item]}
                </button>
              ))}
            </div>
          ) : null}
        </div>

        {sourceMode === "browse" && connection ? (
          <div className="flex items-center gap-3 rounded-lg border border-line bg-surface px-3 py-1.5 text-xs">
            <span className="size-2 shrink-0 rounded-full bg-green" />
            <span className="text-muted">
              {GIT_PROVIDER_LABELS[provider]} connected as{" "}
              <span className="font-mono font-medium text-ink">
                @{connection.username}
              </span>
            </span>
            <button
              type="button"
              disabled={disconnect.isPending}
              onClick={() => {
                void confirm({
                  title: `Disconnect ${GIT_PROVIDER_LABELS[provider]}?`,
                  description:
                    "The saved token is removed. Repositories already imported stay as they are.",
                  confirmLabel: "Disconnect",
                  tone: "danger",
                }).then((accepted) => {
                  if (accepted) disconnect.mutate();
                });
              }}
              className="inline-flex items-center gap-1 text-muted transition-colors hover:text-red disabled:opacity-50"
            >
              {disconnect.isPending ? (
                <Loader2 className="size-3.5 animate-spin" />
              ) : (
                <Unplug className="size-3.5" strokeWidth={1.5} />
              )}
              Disconnect
            </button>
          </div>
        ) : null}
      </div>

      {sourceMode === "browse" && connections.isLoading ? (
        <div className="h-[640px] rounded-xl bg-elevated" />
      ) : sourceMode === "browse" && !connection ? (
        <Card className="max-w-2xl">
          <CardHeader>
            <CardTitle>Connect {GIT_PROVIDER_LABELS[provider]}</CardTitle>
            <p className="mt-1 text-[13px] leading-5 text-muted">
              {providerDescription(provider)} Tokens are stored encrypted and
              reused for listing, imports, and re-imports.
            </p>
          </CardHeader>
          <CardContent>
            <form
              className="space-y-4"
              onSubmit={(event) => {
                event.preventDefault();
                connect.mutate();
              }}
            >
              <div className="space-y-1.5">
                <Label htmlFor="provider-token">Personal access token</Label>
                <div className="relative">
                  <KeyRound
                    className="pointer-events-none absolute left-3 top-1/2 size-4 -translate-y-1/2 text-faint"
                    strokeWidth={1.5}
                  />
                  <Input
                    id="provider-token"
                    type="password"
                    autoComplete="off"
                    spellCheck={false}
                    required
                    minLength={8}
                    maxLength={4096}
                    value={token}
                    onChange={(event) => setToken(event.target.value)}
                    placeholder="Paste a read-only token"
                    className="pl-9 font-mono text-[13px]"
                  />
                </div>
                <p className="text-xs leading-5 text-faint">
                  {TOKEN_HELP[provider]}
                </p>
              </div>
              <div className="flex justify-end">
                <Button
                  type="submit"
                  variant="primary"
                  disabled={connect.isPending || token.trim().length < 8}
                >
                  {connect.isPending ? (
                    <Loader2 className="size-4 animate-spin" />
                  ) : null}
                  Connect {GIT_PROVIDER_LABELS[provider]}
                </Button>
              </div>
            </form>
          </CardContent>
        </Card>
      ) : null}

      {sourceMode === "url" ? (
        <div className="grid items-start gap-6 lg:grid-cols-[minmax(0,1fr)_380px]">
          <Card className="h-fit">
            <CardHeader>
              <CardTitle>Repository URL</CardTitle>
              <p className="mt-1 text-xs leading-5 text-muted">
                Paste a GitHub or GitLab HTTPS URL. Public repositories need no
                token; private repositories use your connected account.
              </p>
            </CardHeader>
            <CardContent className="space-y-5">
              <div className="space-y-1.5">
                <Label htmlFor="source-url">Repository URL</Label>
                <div className="relative">
                  <Link2
                    className="pointer-events-none absolute left-3 top-1/2 size-4 -translate-y-1/2 text-faint"
                    strokeWidth={1.5}
                  />
                  <Input
                    id="source-url"
                    type="url"
                    inputMode="url"
                    autoComplete="off"
                    spellCheck={false}
                    value={sourceUrl}
                    onChange={(event) => updateSourceUrl(event.target.value)}
                    placeholder="https://github.com/owner/repository"
                    className="pl-9 font-mono text-[13px]"
                  />
                </div>
                <div className="min-h-5">
                  {sourceUrl.trim() && !parsedUrl ? (
                    <p className="text-xs leading-5 text-red">
                      Enter a valid HTTPS repository URL, not a file or branch
                      URL
                    </p>
                  ) : parsedUrl ? (
                    <p className="truncate font-mono text-xs leading-5 text-faint">
                      {parsedUrl.displayPath}
                    </p>
                  ) : null}
                </div>
              </div>

              <fieldset className="space-y-2">
                <legend className="text-[13px] font-medium text-ink">
                  Repository access
                </legend>
                <div className="grid gap-2 sm:grid-cols-2">
                  {[
                    {
                      value: "public" as const,
                      icon: Globe,
                      title: "Public",
                      description: "No token needed",
                    },
                    {
                      value: "private" as const,
                      icon: Lock,
                      title: "Private",
                      description: "Uses stored token and proxy",
                    },
                  ].map((option) => (
                    <button
                      key={option.value}
                      type="button"
                      onClick={() => setRepositoryVisibility(option.value)}
                      className={cn(
                        "flex items-start gap-2.5 rounded-lg border px-3 py-2.5 text-left transition-colors",
                        repositoryVisibility === option.value
                          ? "border-accent bg-accent-soft/60"
                          : "border-line hover:border-line-strong"
                      )}
                    >
                      <option.icon
                        className="mt-0.5 size-4 shrink-0 text-muted"
                        strokeWidth={1.5}
                      />
                      <span className="min-w-0">
                        <span className="block text-[13px] font-medium text-ink">
                          {option.title}
                        </span>
                        <span className="mt-0.5 block text-xs text-muted">
                          {option.description}
                        </span>
                      </span>
                    </button>
                  ))}
                </div>
              </fieldset>

              {repositoryVisibility === "private" ? (
                !parsedUrl ? (
                  <p className="rounded-lg border border-line bg-canvas px-3 py-2.5 text-xs leading-5 text-muted">
                    Paste a valid repository URL to configure private access
                  </p>
                ) : !urlProvider ? (
                  <p className="rounded-lg border border-line bg-canvas px-3 py-2.5 text-xs leading-5 text-muted">
                    Private URL imports support github.com and gitlab.com. Use
                    Browse for a self-hosted GitLab instance.
                  </p>
                ) : urlConnection ? (
                  <div className="flex items-center gap-2.5 rounded-lg border border-green/25 bg-green-soft px-3 py-2.5 text-xs">
                    <span className="size-2 shrink-0 rounded-full bg-green" />
                    <span className="text-ink">
                      {GIT_PROVIDER_LABELS[urlProvider]} connected as{" "}
                      <span className="font-mono font-medium">
                        @{urlConnection.username}
                      </span>
                    </span>
                  </div>
                ) : (
                  <form
                    className="space-y-3 rounded-lg border border-line bg-canvas p-4"
                    onSubmit={(event) => {
                      event.preventDefault();
                      connectUrlProvider.mutate();
                    }}
                  >
                    <div className="space-y-1.5">
                      <Label htmlFor="url-provider-token">
                        {GIT_PROVIDER_LABELS[urlProvider]} personal access token
                      </Label>
                      <div className="relative">
                        <KeyRound
                          className="pointer-events-none absolute left-3 top-1/2 size-4 -translate-y-1/2 text-faint"
                          strokeWidth={1.5}
                        />
                        <Input
                          id="url-provider-token"
                          type="password"
                          autoComplete="off"
                          spellCheck={false}
                          required
                          minLength={8}
                          maxLength={4096}
                          value={urlToken}
                          onChange={(event) => setUrlToken(event.target.value)}
                          placeholder="Paste a read-only token"
                          className="pl-9 font-mono text-[13px]"
                        />
                      </div>
                      <p className="text-xs leading-5 text-faint">
                        {TOKEN_HELP[urlProvider]}
                      </p>
                    </div>
                    <Button
                      type="submit"
                      variant="secondary"
                      size="sm"
                      disabled={
                        connectUrlProvider.isPending ||
                        urlToken.trim().length < 8
                      }
                    >
                      {connectUrlProvider.isPending ? (
                        <Loader2 className="size-4 animate-spin" />
                      ) : null}
                      Connect {GIT_PROVIDER_LABELS[urlProvider]}
                    </Button>
                  </form>
                )
              ) : (
                <p className="rounded-lg border border-green/25 bg-green-soft px-3 py-2.5 text-xs leading-5 text-green">
                  Public import: no personal access token required.
                </p>
              )}
            </CardContent>
          </Card>
          {projectDetailsCard}
        </div>
      ) : null}

      {sourceMode === "browse" && connection ? (
        <div className="grid items-start gap-6 lg:grid-cols-[minmax(0,1fr)_380px]">
          <Card className="flex h-[640px] flex-col overflow-hidden">
            <CardHeader className="flex shrink-0 flex-row items-center justify-between gap-3">
              <div className="min-w-0">
                <div className="flex items-center gap-2">
                  <CardTitle>Repositories</CardTitle>
                  {!repositories.isLoading ? (
                    <span className="font-mono text-xs tabular-nums text-faint">
                      {visibleRepositories.length}
                      {filter.trim() ? ` of ${allRepositories.length}` : ""}
                    </span>
                  ) : null}
                </div>
              </div>
              <div className="relative w-56 shrink-0">
                <Search
                  className="pointer-events-none absolute left-2.5 top-1/2 size-4 -translate-y-1/2 text-faint"
                  strokeWidth={1.5}
                />
                <Input
                  value={filter}
                  onChange={(event) => setFilter(event.target.value)}
                  placeholder="Filter repositories"
                  className="h-8 pl-8 pr-7 text-[13px]"
                  aria-label="Filter repositories"
                />
                {filter ? (
                  <button
                    type="button"
                    onClick={() => setFilter("")}
                    aria-label="Clear filter"
                    className="absolute right-2 top-1/2 -translate-y-1/2 rounded p-0.5 text-faint hover:text-ink"
                  >
                    <X className="size-3.5" strokeWidth={1.5} />
                  </button>
                ) : null}
              </div>
            </CardHeader>

            <div className="min-h-0 flex-1 overflow-y-auto">
              {repositories.isLoading ? (
                <div className="divide-y divide-line">
                  {[1, 2, 3, 4, 5, 6].map((key) => (
                    <div key={key} className="px-4 py-3.5">
                      <div className="h-4 w-56 rounded bg-elevated" />
                      <div className="mt-2 h-3 w-36 rounded bg-elevated" />
                    </div>
                  ))}
                </div>
              ) : repositories.error ? (
                <div className="flex h-full items-center justify-center p-6">
                  <p className="rounded-lg border border-red/25 bg-red-soft px-4 py-3 text-[13px] text-red">
                    {errorMessage(repositories.error)}
                  </p>
                </div>
              ) : visibleRepositories.length === 0 ? (
                <div className="flex h-full flex-col items-center justify-center px-6 text-center">
                  <GitFork className="size-5 text-faint" strokeWidth={1.5} />
                  <p className="mt-3 text-sm font-medium text-ink">
                    {filter.trim()
                      ? "No matching repositories"
                      : "No repositories found"}
                  </p>
                  <p className="mt-1 text-xs text-muted">
                    {filter.trim()
                      ? "Try a different filter or clear the search"
                      : "Your connected token has no readable repositories on this page"}
                  </p>
                  {filter.trim() ? (
                    <Button
                      type="button"
                      variant="secondary"
                      size="sm"
                      className="mt-4"
                      onClick={() => setFilter("")}
                    >
                      Clear filter
                    </Button>
                  ) : null}
                </div>
              ) : (
                <div className="divide-y divide-line">
                  {visibleRepositories.map((repository) => {
                    const isSelected = selected?.id === repository.id;
                    return (
                      <button
                        key={`${repository.id}:${repository.path}`}
                        type="button"
                        onClick={() => selectRepository(repository)}
                        className={cn(
                          "flex w-full items-center gap-3 border-l-2 px-4 py-3 text-left transition-colors",
                          isSelected
                            ? "border-l-accent bg-accent-soft/60"
                            : "border-l-transparent hover:bg-elevated/60"
                        )}
                      >
                        <div className="min-w-0 flex-1">
                          <p className="truncate text-sm font-medium text-ink">
                            {repository.path}
                          </p>
                          <div className="mt-1 flex items-center gap-3 text-xs text-faint">
                            <span className="inline-flex items-center gap-1">
                              {repository.private ? (
                                <Lock className="size-3.5" strokeWidth={1.5} />
                              ) : (
                                <Globe className="size-3.5" strokeWidth={1.5} />
                              )}
                              {repository.private ? "Private" : "Public"}
                            </span>
                            <span className="inline-flex min-w-0 items-center gap-1 font-mono">
                              <GitBranch
                                className="size-3.5 shrink-0"
                                strokeWidth={1.5}
                              />
                              <span className="truncate">
                                {repository.defaultBranch}
                              </span>
                            </span>
                            {repository.updatedAt ? (
                              <span className="hidden shrink-0 tabular-nums sm:inline">
                                Updated {relativeTime(repository.updatedAt)}
                              </span>
                            ) : null}
                          </div>
                        </div>
                        <Check
                          className={cn(
                            "size-4 shrink-0 text-accent transition-opacity",
                            isSelected ? "opacity-100" : "opacity-0"
                          )}
                          strokeWidth={1.75}
                        />
                      </button>
                    );
                  })}
                </div>
              )}
            </div>

            <div className="flex shrink-0 items-center justify-between border-t border-line bg-canvas/50 px-4 py-2.5">
              <Button
                type="button"
                variant="ghost"
                size="sm"
                disabled={page <= 1 || repositories.isFetching}
                onClick={() => setPage((value) => Math.max(1, value - 1))}
              >
                <ChevronLeft className="size-4" strokeWidth={1.5} />
                Previous
              </Button>
              <span className="font-mono text-xs tabular-nums text-faint">
                Page {page}
              </span>
              <Button
                type="button"
                variant="ghost"
                size="sm"
                disabled={
                  !repositories.data?.hasMore || repositories.isFetching
                }
                onClick={() => setPage((value) => value + 1)}
              >
                Next
                <ChevronRight className="size-4" strokeWidth={1.5} />
              </Button>
            </div>
          </Card>

          {projectDetailsCard}
        </div>
      ) : null}
    </div>
  );
}
