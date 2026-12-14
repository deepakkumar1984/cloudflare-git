import { useMutation } from "@tanstack/react-query";
import { Check, Clipboard, KeyRound, Loader2, ShieldAlert } from "lucide-react";
import { useEffect, useState } from "react";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogHeader,
  DialogTitle,
} from "@/components/ui/dialog";
import { shellQuote } from "@shared/shell";
import { api, errorMessage } from "@/lib/api";
import type { CloneCredentials } from "@/lib/types";
import { cn, copyText, dateTime } from "@/lib/utils";

type Scope = "read" | "write";

function CodeRow({ label, value }: { label: string; value: string }) {
  const [copied, setCopied] = useState(false);

  async function copy() {
    await copyText(value);
    setCopied(true);
    window.setTimeout(() => setCopied(false), 1500);
  }

  return (
    <div>
      <p className="mb-1.5 text-xs font-medium text-muted">{label}</p>
      <div className="flex items-start gap-2 rounded-xl border border-line bg-[#161619] p-3 text-[#ededef]">
        <code className="min-w-0 flex-1 break-all py-1.5 font-mono text-xs leading-5">
          {value}
        </code>
        <button
          type="button"
          onClick={copy}
          className="flex size-10 shrink-0 items-center justify-center rounded-lg text-[#a1a1aa] transition-colors hover:bg-white/10 hover:text-white"
          aria-label={`Copy ${label}`}
        >
          {copied ? (
            <Check className="size-4 text-[#4cc38a]" strokeWidth={1.5} />
          ) : (
            <Clipboard className="size-4" strokeWidth={1.5} />
          )}
        </button>
      </div>
    </div>
  );
}

export function CloneDialog({
  open,
  onOpenChange,
  groupSlug,
  projectSlug,
  defaultBranch,
  canWrite,
  ready,
}: {
  open: boolean;
  onOpenChange: (open: boolean) => void;
  groupSlug: string;
  projectSlug: string;
  defaultBranch: string;
  canWrite: boolean;
  ready: boolean;
}) {
  const [scope, setScope] = useState<Scope>("read");
  const [credentials, setCredentials] = useState<CloneCredentials | null>(null);
  const [error, setError] = useState<string | null>(null);

  useEffect(() => {
    if (!open) {
      setCredentials(null);
      setError(null);
      setScope("read");
    }
  }, [open]);

  const mutation = useMutation({
    mutationFn: () =>
      api.post<CloneCredentials>(
        `/groups/${groupSlug}/projects/${projectSlug}/clone_credentials`,
        { scope }
      ),
    onSuccess: (data) => {
      setCredentials(data);
      setError(null);
    },
    onError: (cause) => setError(errorMessage(cause)),
  });

  const token = credentials?.token;
  const remote = credentials?.remote;
  const authHeaderArg = token
    ? `http.extraHeader=${shellQuote(`Authorization: Bearer ${token}`)}`
    : "";
  const cloneCommand =
    token && remote
      ? `git -c ${authHeaderArg} clone -- ${shellQuote(remote)}`
      : "";
  const pushCommand = token
    ? `git -c ${authHeaderArg} push -u origin -- ${shellQuote(defaultBranch)}`
    : "";

  return (
    <Dialog open={open} onOpenChange={onOpenChange}>
      <DialogContent className="max-w-2xl">
        <DialogHeader>
          <DialogTitle>Clone & push</DialogTitle>
          <DialogDescription>
            Temporary credentials expire after 30 minutes and are shown once
          </DialogDescription>
        </DialogHeader>

        {!ready ? (
          <div className="rounded-xl border border-accent/25 bg-accent-soft px-4 py-3 text-sm text-accent-strong">
            The repository is not ready yet. Retry setup from the project banner
            first.
          </div>
        ) : (
          <div className="space-y-5">
            <div className="grid grid-cols-2 gap-1 rounded-xl border border-line bg-elevated p-1">
              <button
                type="button"
                onClick={() => {
                  setScope("read");
                  setCredentials(null);
                  setError(null);
                }}
                className={cn(
                  "h-10 rounded-lg px-3 text-[13px] font-medium transition-colors",
                  scope === "read"
                    ? "bg-surface text-ink shadow-card"
                    : "text-muted hover:text-ink"
                )}
              >
                Read only
              </button>
              <button
                type="button"
                onClick={() => {
                  setScope("write");
                  setCredentials(null);
                  setError(null);
                }}
                disabled={!canWrite}
                className={cn(
                  "h-10 rounded-lg px-3 text-[13px] font-medium transition-colors disabled:cursor-not-allowed disabled:opacity-40",
                  scope === "write"
                    ? "bg-surface text-ink shadow-card"
                    : "text-muted hover:text-ink"
                )}
              >
                Read & write
              </button>
            </div>

            {!credentials ? (
              <div className="rounded-xl border border-line bg-canvas/60 p-5">
                <div className="flex items-start gap-3">
                  <span className="flex size-10 shrink-0 items-center justify-center rounded-xl border border-line bg-surface">
                    <KeyRound
                      className="size-4 text-accent"
                      strokeWidth={1.5}
                    />
                  </span>
                  <div>
                    <p className="text-sm font-medium text-ink">
                      Generate a temporary token
                    </p>
                    <p className="mt-1 text-[13px] leading-5 text-muted">
                      {scope === "write"
                        ? "Allows cloning, fetching, and pushing to any branch."
                        : "Allows cloning, fetching, and pulling without write access."}
                    </p>
                  </div>
                </div>
                <Button
                  variant="primary"
                  className="mt-4"
                  onClick={() => mutation.mutate()}
                  disabled={mutation.isPending}
                >
                  {mutation.isPending ? (
                    <Loader2 className="size-4 animate-spin" />
                  ) : (
                    <KeyRound className="size-4" strokeWidth={1.5} />
                  )}
                  Generate credential
                </Button>
              </div>
            ) : (
              <div className="space-y-4">
                <div className="flex flex-wrap items-center gap-2 text-xs text-muted">
                  <Badge
                    tone={credentials.scope === "write" ? "accent" : "neutral"}
                  >
                    {credentials.scope === "write"
                      ? "Read & write"
                      : "Read only"}
                  </Badge>
                  <span>Expires {dateTime(credentials.expiresAt)}</span>
                </div>

                <CodeRow
                  label={
                    scope === "write" ? "Push from existing checkout" : "Clone"
                  }
                  value={scope === "write" ? pushCommand : cloneCommand}
                />
                <CodeRow label="Remote URL" value={remote ?? ""} />

                <div className="flex items-start gap-2.5 rounded-xl border border-red/20 bg-red-soft px-4 py-3 text-[13px] leading-5 text-red">
                  <ShieldAlert
                    className="mt-0.5 size-4 shrink-0"
                    strokeWidth={1.5}
                  />
                  <p>
                    This token appears in the command above. Avoid sharing it or
                    saving it in shell history on shared machines.
                  </p>
                </div>

                <Button
                  variant="secondary"
                  onClick={() => {
                    setCredentials(null);
                    mutation.mutate();
                  }}
                  disabled={mutation.isPending}
                >
                  {mutation.isPending ? (
                    <Loader2 className="size-4 animate-spin" />
                  ) : null}
                  Generate another
                </Button>
              </div>
            )}

            {error ? (
              <p
                role="alert"
                className="rounded-lg border border-red/20 bg-red-soft px-3.5 py-2.5 text-[13px] text-red"
              >
                {error}
              </p>
            ) : null}
          </div>
        )}
      </DialogContent>
    </Dialog>
  );
}
