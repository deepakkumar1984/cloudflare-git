import { useMutation, useQueryClient } from "@tanstack/react-query";
import {
  Check,
  ChevronRight,
  Clipboard,
  Database,
  File,
  FileArchive,
  FileCode2,
  FileJson,
  FileText,
  Folder,
  GitBranch,
  GitCompareArrows,
  Image as ImageIcon,
  Loader2,
  Maximize2,
} from "lucide-react";
import { useState } from "react";
import {
  Link,
  useNavigate,
  useParams,
  useSearchParams,
} from "react-router-dom";
import { toast } from "sonner";
import { EmptyState } from "@/components/EmptyState";
import { ErrorState } from "@/components/FeedbackState";
import { Markdown } from "@/components/Markdown";
import { RepositorySubNav } from "@/components/RepositorySubNav";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import {
  Dialog,
  DialogContent,
  DialogHeader,
  DialogTitle,
} from "@/components/ui/dialog";
import { Select } from "@/components/ui/select";
import { api, errorMessage } from "@/lib/api";
import {
  useProject,
  useRepository,
  useRepositoryReadme,
  useRepositoryTree,
} from "@/lib/queries";
import { cn, copyText, relativeTime } from "@/lib/utils";

function FileGlyph({ name, directory }: { name: string; directory: boolean }) {
  if (directory)
    return <Folder className="size-4 text-accent" strokeWidth={1.5} />;
  const extension = name.split(".").at(-1)?.toLowerCase();
  if (extension === "json")
    return <FileJson className="size-4 text-blue" strokeWidth={1.5} />;
  if (
    ["ts", "tsx", "js", "jsx", "css", "html", "py", "go", "rs"].includes(
      extension || ""
    )
  ) {
    return <FileCode2 className="size-4 text-green" strokeWidth={1.5} />;
  }
  if (["md", "markdown", "txt"].includes(extension || "")) {
    return <FileText className="size-4 text-muted" strokeWidth={1.5} />;
  }
  if (["png", "jpg", "jpeg", "gif", "webp", "svg"].includes(extension || "")) {
    return <ImageIcon className="size-4 text-blue" strokeWidth={1.5} />;
  }
  if (["zip", "gz", "tar", "rar"].includes(extension || "")) {
    return <FileArchive className="size-4 text-muted" strokeWidth={1.5} />;
  }
  return <File className="size-4 text-muted" strokeWidth={1.5} />;
}

export function RepositoryPage() {
  const { groupSlug = "", projectSlug = "" } = useParams();
  const projectQuery = useProject(groupSlug, projectSlug);
  const navigate = useNavigate();
  const [searchParams, setSearchParams] = useSearchParams();
  const queryClient = useQueryClient();
  const summary = useRepository(groupSlug, projectSlug);
  const [copied, setCopied] = useState(false);
  const [readmeModalOpen, setReadmeModalOpen] = useState(false);

  const branch =
    searchParams.get("ref") ||
    summary.data?.defaultBranch ||
    projectQuery.data?.project.defaultBranch ||
    "main";
  const path = searchParams.get("path") || "";
  const tree = useRepositoryTree(
    groupSlug,
    projectSlug,
    branch,
    path,
    Boolean(summary.data && !summary.data.isEmpty)
  );
  const readme = useRepositoryReadme(groupSlug, projectSlug);

  function setLocation(nextPath: string, nextBranch = branch) {
    const params = new URLSearchParams();
    params.set("ref", nextBranch);
    if (nextPath) params.set("path", nextPath);
    setSearchParams(params);
  }

  async function invalidateRepo() {
    await Promise.all([
      queryClient.invalidateQueries({
        queryKey: ["repository", groupSlug, projectSlug],
      }),
      queryClient.invalidateQueries({
        queryKey: ["project", groupSlug, projectSlug],
      }),
    ]);
  }

  const seed = useMutation({
    mutationFn: () =>
      api.post(
        `/groups/${groupSlug}/projects/${projectSlug}/repository/dev-seed`
      ),
    onSuccess: async () => {
      toast.success("Demo repository created");
      await invalidateRepo();
    },
    onError: (error) => toast.error(errorMessage(error)),
  });

  async function copyRemote() {
    if (!summary.data?.remote) return;
    await copyText(summary.data.remote);
    setCopied(true);
    window.setTimeout(() => setCopied(false), 1500);
  }

  const segments = path.split("/").filter(Boolean);
  const latest = tree.data?.commit;

  if (summary.isLoading) {
    return <div className="h-80 rounded-xl bg-elevated" />;
  }

  if (summary.error) {
    return (
      <ErrorState
        title="Could not load repository"
        description="Check that repository setup completed and try again."
        onRetry={() => void summary.refetch()}
      />
    );
  }

  const repo = summary.data;
  if (!repo || repo.isEmpty) {
    return (
      <EmptyState
        icon={GitBranch}
        title="This repository is empty"
        description={
          <>
            Push a first commit to{" "}
            <code className="font-mono text-ink">
              {repo?.defaultBranch || "main"}
            </code>{" "}
            using a write credential from the Clone dialog.
          </>
        }
        action={
          import.meta.env.DEV ? (
            <Button
              variant="secondary"
              onClick={() => seed.mutate()}
              disabled={seed.isPending}
            >
              {seed.isPending ? (
                <Loader2 className="size-4 animate-spin" />
              ) : (
                <Database className="size-4" strokeWidth={1.5} />
              )}
              Load demo files
            </Button>
          ) : null
        }
      />
    );
  }

  return (
    <div className="space-y-5">
      <div className="flex flex-wrap items-center justify-between gap-3">
        <RepositorySubNav
          groupSlug={groupSlug}
          projectSlug={projectSlug}
          branchCount={repo.branches.length}
          currentRef={branch}
        />

        {branch !== repo.defaultBranch ? (
          <Button asChild variant="secondary">
            <Link
              to={`/groups/${groupSlug}/${projectSlug}/repository/compare?base=${encodeURIComponent(repo.defaultBranch)}&head=${encodeURIComponent(branch)}`}
            >
              <GitCompareArrows className="size-4" strokeWidth={1.5} />
              Compare to {repo.defaultBranch}
            </Link>
          </Button>
        ) : null}
      </div>

      <div className="grid gap-6 xl:grid-cols-[minmax(0,1.5fr)_minmax(300px,0.65fr)]">
        <div className="min-w-0 space-y-5">
          <div className="overflow-hidden rounded-xl border border-line bg-surface shadow-card">
            <div className="flex flex-wrap items-center justify-between gap-3 border-b border-line px-4 py-3">
              <div className="flex min-w-0 items-center gap-2.5">
                <GitBranch
                  className="size-4 shrink-0 text-faint"
                  strokeWidth={1.5}
                />
                <Select
                  value={branch}
                  onChange={(event) => setLocation("", event.target.value)}
                  wrapperClassName="w-48 max-w-full"
                  className="font-mono text-xs"
                  aria-label="Branch"
                >
                  {repo.branches.map((item) => (
                    <option key={item.name} value={item.name}>
                      {item.name}
                    </option>
                  ))}
                </Select>
                <span className="hidden truncate font-mono text-xs tabular-nums text-faint sm:inline">
                  {repo.branches
                    .find((item) => item.name === branch)
                    ?.sha.slice(0, 8)}
                </span>
              </div>
            </div>

            {segments.length > 0 ? (
              <div className="flex flex-wrap items-center gap-1 border-b border-line bg-canvas/50 px-4 py-2 font-mono text-xs text-muted">
                <button
                  type="button"
                  onClick={() => setLocation("")}
                  className="min-h-8 rounded-md px-2 hover:bg-surface hover:text-ink"
                >
                  {projectQuery.data?.project.name || projectSlug}
                </button>
                {segments.map((segment, index) => (
                  <span
                    key={`${segment}-${index}`}
                    className="flex items-center gap-1"
                  >
                    <ChevronRight className="size-3.5 text-faint" />
                    <button
                      type="button"
                      onClick={() =>
                        setLocation(segments.slice(0, index + 1).join("/"))
                      }
                      className="min-h-8 rounded-md px-2 hover:bg-surface hover:text-ink"
                    >
                      {segment}
                    </button>
                  </span>
                ))}
              </div>
            ) : null}

            {tree.isLoading ? (
              <div className="divide-y divide-line">
                {[1, 2, 3, 4].map((key) => (
                  <div key={key} className="px-4 py-3.5">
                    <div className="h-4 w-48 rounded bg-elevated" />
                  </div>
                ))}
              </div>
            ) : tree.error ? (
              <div className="px-5 py-12 text-center text-sm text-muted">
                This folder could not be loaded
              </div>
            ) : (
              <div className="divide-y divide-line">
                {tree.data?.truncated ? (
                  <p className="border-b border-line bg-accent-soft px-4 py-2.5 text-xs text-accent-strong">
                    Showing the first {tree.data.entries.length} entries in this
                    folder.
                  </p>
                ) : null}
                {tree.data?.entries.length === 0 ? (
                  <p className="px-5 py-10 text-center text-sm text-muted">
                    This folder is empty
                  </p>
                ) : (
                  tree.data?.entries.map((entry) => (
                    <button
                      key={entry.path}
                      type="button"
                      onClick={() =>
                        entry.type === "tree"
                          ? setLocation(entry.path)
                          : navigate(
                              `/groups/${groupSlug}/${projectSlug}/repository/blob?ref=${encodeURIComponent(branch)}&path=${encodeURIComponent(entry.path)}`
                            )
                      }
                      className="flex min-h-11 w-full items-center gap-3 px-4 py-2.5 text-left transition-colors hover:bg-elevated/60"
                    >
                      <FileGlyph
                        name={entry.name}
                        directory={entry.type === "tree"}
                      />
                      <span className="min-w-0 flex-1 truncate text-sm text-ink">
                        {entry.name}
                      </span>
                      <span className="hidden font-mono text-xs tabular-nums text-faint sm:inline">
                        {entry.hash.slice(0, 7)}
                      </span>
                    </button>
                  ))
                )}
              </div>
            )}

            {latest ? (
              <div className="flex items-center gap-3 border-t border-line bg-canvas/50 px-4 py-2.5 text-xs">
                <span className="font-mono tabular-nums text-faint">
                  {latest.hash.slice(0, 8)}
                </span>
                <Link
                  to={`/groups/${groupSlug}/${projectSlug}/repository/commits/${latest.hash}`}
                  className="min-w-0 flex-1 truncate text-muted hover:text-ink"
                >
                  {latest.message.split("\n")[0]}
                </Link>
                <span className="hidden shrink-0 tabular-nums text-faint sm:block">
                  {latest.author.name} · {relativeTime(latest.authoredAt)}
                </span>
              </div>
            ) : null}
          </div>

          {!path && readme.data?.readme ? (
            <div className="overflow-hidden rounded-xl border border-line bg-surface shadow-card">
              <div className="flex items-center justify-between border-b border-line px-5 py-3">
                <span className="flex items-center gap-2 font-mono text-xs text-muted">
                  <FileText className="size-4" strokeWidth={1.5} />
                  {readme.data.readme.path}
                </span>
                <Button
                  type="button"
                  variant="ghost"
                  onClick={() => setReadmeModalOpen(true)}
                >
                  <Maximize2 className="size-4" strokeWidth={1.5} />
                  Expand
                </Button>
              </div>
              <div className="max-h-52 overflow-y-auto px-6 py-4">
                <Markdown>{readme.data.readme.content}</Markdown>
              </div>
            </div>
          ) : null}
        </div>

        <aside className="min-w-0 space-y-4">
          <div className="rounded-xl border border-line bg-surface p-5 shadow-card">
            <p className="mono-label">Git remote</p>
            <div className="mt-2 flex items-center gap-1.5 rounded-lg border border-line bg-canvas pl-3 pr-1">
              <code className="min-w-0 flex-1 truncate py-2 font-mono text-xs text-muted">
                {repo.remote || "Not provisioned"}
              </code>
              {repo.remote ? (
                <button
                  type="button"
                  onClick={copyRemote}
                  className="flex size-10 shrink-0 items-center justify-center rounded-md text-muted transition-colors hover:bg-surface hover:text-ink"
                  aria-label="Copy remote URL"
                  title="Copy remote URL"
                >
                  {copied ? (
                    <Check className="size-4 text-green" strokeWidth={1.5} />
                  ) : (
                    <Clipboard className="size-4" strokeWidth={1.5} />
                  )}
                </button>
              ) : null}
            </div>

            <div className="mt-5 border-t border-line pt-4">
              <div className="flex items-center justify-between">
                <span className="text-xs font-medium text-ink">Branches</span>
                <Badge tone="outline">{repo.branches.length}</Badge>
              </div>
              <div className="mt-2.5 space-y-1">
                {repo.branches.slice(0, 6).map((item) => (
                  <button
                    key={item.name}
                    type="button"
                    onClick={() => setLocation("", item.name)}
                    className={cn(
                      "flex min-h-10 w-full items-center justify-between gap-2 rounded-lg px-2.5 text-left text-xs transition-colors",
                      item.name === branch
                        ? "bg-accent-soft font-medium text-accent-strong"
                        : "text-muted hover:bg-elevated hover:text-ink"
                    )}
                  >
                    <span className="min-w-0 truncate font-mono">
                      {item.name}
                    </span>
                    {item.name === repo.defaultBranch ? (
                      <Badge tone="outline">Default</Badge>
                    ) : null}
                  </button>
                ))}
              </div>
              <Link
                to={`/groups/${groupSlug}/${projectSlug}/repository/branches`}
                className="mt-3 inline-flex min-h-9 items-center text-xs font-medium text-accent hover:underline"
              >
                Manage branches →
              </Link>
            </div>
          </div>
        </aside>
      </div>

      {readme.data?.readme ? (
        <Dialog open={readmeModalOpen} onOpenChange={setReadmeModalOpen}>
          <DialogContent className="max-w-4xl">
            <DialogHeader>
              <DialogTitle className="font-mono">
                {readme.data.readme.path}
              </DialogTitle>
            </DialogHeader>
            <Markdown>{readme.data.readme.content}</Markdown>
          </DialogContent>
        </Dialog>
      ) : null}
    </div>
  );
}
