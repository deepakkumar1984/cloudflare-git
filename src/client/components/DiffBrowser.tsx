import { useQuery } from "@tanstack/react-query";
import {
  AlertTriangle,
  ChevronLeft,
  ChevronRight,
  ExternalLink,
  FileDiff,
  Search,
  X,
} from "lucide-react";
import { useState } from "react";
import { Link } from "react-router-dom";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { errorMessage } from "@/lib/api";
import type {
  MergeRequestChangedFile,
  MergeRequestFilePatch,
  MergeRequestPatchResponse,
} from "@/lib/types";
import { cn } from "@/lib/utils";

const statusLetter: Record<MergeRequestChangedFile["status"], string> = {
  added: "A",
  modified: "M",
  deleted: "D",
  renamed: "R",
};

export function FilePatchView({ patch }: { patch: MergeRequestFilePatch }) {
  if (patch.binary) {
    return (
      <div className="rounded-xl border border-line bg-surface px-5 py-10 text-center">
        <FileDiff className="mx-auto size-5 text-faint" />
        <p className="mt-2 text-[13px] font-medium">Binary file</p>
        <p className="mt-1 text-[11px] text-muted">
          Binary patches are not rendered in the browser.
        </p>
      </div>
    );
  }
  if (patch.tooLarge) {
    return (
      <div className="rounded-xl border border-line bg-surface px-5 py-10 text-center">
        <AlertTriangle className="mx-auto size-5 text-accent" />
        <p className="mt-2 text-[13px] font-medium">
          File is too large to display
        </p>
        <p className="mt-1 text-[11px] text-muted">
          Open the file in your local checkout to review it.
        </p>
      </div>
    );
  }
  if (patch.hunks.length === 0) {
    return (
      <div className="rounded-xl border border-line bg-surface px-5 py-10 text-center">
        <p className="text-[13px] text-muted">
          {patch.status === "renamed"
            ? "File renamed without content changes."
            : "No textual changes to show."}
        </p>
      </div>
    );
  }

  return (
    <div className="diff-view">
      {patch.hunks.map((hunk, hunkIndex) => {
        let oldLine = hunk.oldStart;
        let newLine = hunk.newStart;
        return (
          <div key={`${hunk.oldStart}-${hunk.newStart}-${hunkIndex}`}>
            <div className="diff-line bg-canvas px-3 py-1 text-[11px] text-faint">
              @@ -{hunk.oldStart},{hunk.oldLines} +{hunk.newStart},
              {hunk.newLines} @@
            </div>
            {hunk.lines.map((line, lineIndex) => {
              const prefix = line[0];
              const content = line.slice(1);
              const oldNumber =
                prefix === "+" || prefix === "\\" ? "" : oldLine;
              const newNumber =
                prefix === "-" || prefix === "\\" ? "" : newLine;
              if (prefix === "+") newLine += 1;
              else if (prefix === "-") oldLine += 1;
              else if (prefix === " ") {
                oldLine += 1;
                newLine += 1;
              }
              return (
                <div
                  key={lineIndex}
                  className={cn(
                    "diff-line",
                    prefix === "+" && "diff-line-add",
                    prefix === "-" && "diff-line-del",
                    prefix === "\\" && "text-faint"
                  )}
                >
                  <span className="diff-gutter">{oldNumber}</span>
                  <span className="diff-gutter">{newNumber}</span>
                  <span className="diff-code">
                    {prefix}
                    {content}
                  </span>
                </div>
              );
            })}
          </div>
        );
      })}
    </div>
  );
}

interface DiffBrowserProps {
  files: MergeRequestChangedFile[];
  isLoading: boolean;
  error?: unknown;
  errorTitle?: string;
  errorDescription?: string;
  emptyTitle?: string;
  emptyDescription?: string;
  truncated?: boolean;
  baseOutdated?: boolean;
  viewFileRef?: string;
  projectBasePath?: string;
  patchQueryKey: (file: MergeRequestChangedFile) => readonly unknown[];
  fetchPatch: (
    file: MergeRequestChangedFile
  ) => Promise<MergeRequestPatchResponse>;
}

export function DiffBrowser({
  files,
  isLoading,
  error,
  errorTitle = "Could not compute the diff",
  errorDescription = "The branch or commit may not be available.",
  emptyTitle = "No changed files",
  emptyDescription = "There are no file differences to display.",
  truncated = false,
  baseOutdated = false,
  viewFileRef,
  projectBasePath,
  patchQueryKey,
  fetchPatch,
}: DiffBrowserProps) {
  const [selectedPath, setSelectedPath] = useState<string | null>(null);
  const [filter, setFilter] = useState("");

  const needle = filter.trim().toLowerCase();
  const visibleFiles = needle
    ? files.filter(
        (file) =>
          file.path.toLowerCase().includes(needle) ||
          (file.oldPath?.toLowerCase().includes(needle) ?? false)
      )
    : files;

  const selectedFile =
    visibleFiles.find((file) => file.path === selectedPath) ??
    visibleFiles[0] ??
    null;
  const selectedIndex = selectedFile
    ? visibleFiles.findIndex((file) => file.path === selectedFile.path)
    : -1;

  const patchQuery = useQuery({
    queryKey: selectedFile
      ? patchQueryKey(selectedFile)
      : ["diff-patch", "none"],
    queryFn: () => fetchPatch(selectedFile!),
    enabled: Boolean(selectedFile),
  });

  if (isLoading) {
    return <div className="h-80 rounded-xl bg-elevated" />;
  }

  if (error) {
    return (
      <div className="rounded-xl border border-dashed border-line px-6 py-16 text-center">
        <p className="text-sm font-semibold">{errorTitle}</p>
        <p className="mt-1 text-[13px] text-muted">{errorDescription}</p>
      </div>
    );
  }

  return (
    <div className="space-y-4">
      {baseOutdated ? (
        <div className="flex items-start gap-2 rounded-lg border border-accent/25 bg-accent-soft px-3 py-2.5 text-[12px] text-accent-strong">
          <AlertTriangle className="mt-0.5 size-3.5 shrink-0" />
          The comparison base may be outdated. The app compares from the target
          tip when a common merge base is not available.
        </div>
      ) : null}
      {truncated ? (
        <div className="flex items-start gap-2 rounded-lg border border-accent/25 bg-accent-soft px-3 py-2.5 text-[12px] text-accent-strong">
          <AlertTriangle className="mt-0.5 size-3.5 shrink-0" />
          This diff is truncated. Only the first changed files are shown.
        </div>
      ) : null}

      {files.length === 0 ? (
        <div className="rounded-xl border border-dashed border-line px-6 py-16 text-center">
          <FileDiff className="mx-auto size-6 text-faint" />
          <p className="mt-3 text-sm font-medium">{emptyTitle}</p>
          <p className="mt-1 text-[13px] text-muted">{emptyDescription}</p>
        </div>
      ) : (
        <div className="grid min-w-0 gap-4 lg:grid-cols-[minmax(220px,0.52fr)_minmax(0,1.48fr)]">
          <div className="h-fit overflow-hidden rounded-xl border border-line bg-surface shadow-card lg:sticky lg:top-6">
            <div className="border-b border-line px-3 py-2">
              <p className="mono-label">
                {files.length} changed file{files.length === 1 ? "" : "s"}
              </p>
              {files.length > 6 ? (
                <div className="relative mt-2">
                  <Search className="pointer-events-none absolute left-2.5 top-1/2 size-3.5 -translate-y-1/2 text-faint" />
                  <Input
                    value={filter}
                    onChange={(event) => setFilter(event.target.value)}
                    placeholder="Filter files"
                    className="h-7 pl-7 pr-7 text-[11px]"
                    aria-label="Filter changed files"
                  />
                  {filter ? (
                    <button
                      type="button"
                      onClick={() => setFilter("")}
                      aria-label="Clear file filter"
                      className="absolute right-2 top-1/2 -translate-y-1/2 text-faint hover:text-ink"
                    >
                      <X className="size-3" />
                    </button>
                  ) : null}
                </div>
              ) : null}
            </div>
            <div className="max-h-[65vh] overflow-y-auto p-1.5">
              {visibleFiles.length === 0 ? (
                <p className="px-2 py-4 text-center text-[11px] text-faint">
                  No files match "{filter}"
                </p>
              ) : (
                visibleFiles.map((file) => {
                  const active = selectedFile?.path === file.path;
                  return (
                    <button
                      key={`${file.oldPath}-${file.path}`}
                      type="button"
                      onClick={() => setSelectedPath(file.path)}
                      className={cn(
                        "flex min-h-10 w-full items-start gap-2 rounded-lg px-2.5 py-2 text-left transition-colors",
                        active
                          ? "bg-accent-soft text-accent-strong"
                          : "text-muted hover:bg-canvas hover:text-ink"
                      )}
                    >
                      <span
                        className={cn(
                          "mt-0.5 font-mono text-xs font-semibold",
                          file.status === "added" && "text-green",
                          file.status === "deleted" && "text-red",
                          file.status === "renamed" && "text-blue",
                          file.status === "modified" && "text-accent"
                        )}
                      >
                        {statusLetter[file.status]}
                      </span>
                      <span className="min-w-0 break-all font-mono text-xs leading-5">
                        {file.oldPath && file.oldPath !== file.path ? (
                          <>
                            <span className="text-faint">
                              {file.oldPath} →{" "}
                            </span>
                            {file.path}
                          </>
                        ) : (
                          file.path
                        )}
                      </span>
                    </button>
                  );
                })
              )}
            </div>
          </div>

          <div className="min-w-0">
            {selectedFile ? (
              <div className="mb-3 flex flex-wrap items-center justify-between gap-2 rounded-lg border border-line bg-surface px-3.5 py-2.5 shadow-card">
                <div className="min-w-0 flex-1">
                  <p className="break-all font-mono text-[12px] font-medium text-ink">
                    {selectedFile.oldPath &&
                    selectedFile.oldPath !== selectedFile.path
                      ? `${selectedFile.oldPath} → ${selectedFile.path}`
                      : selectedFile.path}
                  </p>
                  <p className="mt-0.5 font-mono text-[11px] text-faint">
                    {selectedFile.status}
                  </p>
                </div>
                <div className="flex items-center gap-2">
                  {patchQuery.data ? (
                    <div className="flex items-center gap-2 font-mono text-[11px]">
                      <span className="text-green">
                        +{patchQuery.data.patch.additions}
                      </span>
                      <span className="text-red">
                        −{patchQuery.data.patch.deletions}
                      </span>
                    </div>
                  ) : null}
                  {viewFileRef &&
                  projectBasePath &&
                  selectedFile.status !== "deleted" ? (
                    <Button asChild variant="ghost" size="sm">
                      <Link
                        to={`${projectBasePath}/repository/blob?ref=${encodeURIComponent(viewFileRef)}&path=${encodeURIComponent(selectedFile.path)}`}
                      >
                        <ExternalLink className="size-3.5" />
                        View
                      </Link>
                    </Button>
                  ) : null}
                  {visibleFiles.length > 1 ? (
                    <div className="flex items-center gap-0.5 border-l border-line pl-2">
                      <Button
                        type="button"
                        variant="ghost"
                        size="icon-sm"
                        aria-label="Previous changed file"
                        disabled={selectedIndex <= 0}
                        onClick={() => {
                          const prev = visibleFiles[selectedIndex - 1];
                          if (prev) setSelectedPath(prev.path);
                        }}
                      >
                        <ChevronLeft className="size-3.5" />
                      </Button>
                      <span className="px-1 font-mono text-[10px] tabular-nums text-faint">
                        {selectedIndex + 1}/{visibleFiles.length}
                      </span>
                      <Button
                        type="button"
                        variant="ghost"
                        size="icon-sm"
                        aria-label="Next changed file"
                        disabled={selectedIndex >= visibleFiles.length - 1}
                        onClick={() => {
                          const next = visibleFiles[selectedIndex + 1];
                          if (next) setSelectedPath(next.path);
                        }}
                      >
                        <ChevronRight className="size-3.5" />
                      </Button>
                    </div>
                  ) : null}
                </div>
              </div>
            ) : null}
            {patchQuery.isLoading ? (
              <div className="h-64 rounded-xl bg-elevated" />
            ) : patchQuery.error ? (
              <div className="rounded-xl border border-dashed border-line px-5 py-12 text-center text-[13px] text-muted">
                {errorMessage(patchQuery.error)}
              </div>
            ) : patchQuery.data ? (
              <FilePatchView patch={patchQuery.data.patch} />
            ) : null}
          </div>
        </div>
      )}
    </div>
  );
}
