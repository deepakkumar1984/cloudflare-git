import {
  Folder,
  GitBranch,
  GitCommit,
  GitCompareArrows,
  Tag,
} from "lucide-react";
import { NavLink } from "react-router-dom";
import { cn } from "@/lib/utils";

function navClass({ isActive }: { isActive: boolean }) {
  return cn(
    "inline-flex min-h-10 shrink-0 items-center gap-2 rounded-lg px-3.5 text-[13px] font-medium transition-colors",
    isActive ? "bg-surface text-ink shadow-card" : "text-muted hover:text-ink"
  );
}

export function RepositorySubNav({
  groupSlug,
  projectSlug,
  branchCount,
  currentRef,
}: {
  groupSlug: string;
  projectSlug: string;
  branchCount?: number;
  currentRef?: string;
}) {
  const base = `/groups/${groupSlug}/${projectSlug}`;
  const refQuery = currentRef ? `?ref=${encodeURIComponent(currentRef)}` : "";

  return (
    <nav
      aria-label="Repository navigation"
      className="inline-flex max-w-full items-center gap-1 overflow-x-auto rounded-xl border border-line bg-elevated p-1"
    >
      <NavLink to={`${base}/repository${refQuery}`} end className={navClass}>
        <Folder className="size-4" strokeWidth={1.5} />
        Files
      </NavLink>
      <NavLink to={`${base}/repository/branches`} className={navClass}>
        <GitBranch className="size-4" strokeWidth={1.5} />
        Branches
        {typeof branchCount === "number" ? (
          <span className="font-mono text-xs tabular-nums text-faint">
            {branchCount}
          </span>
        ) : null}
      </NavLink>
      <NavLink
        to={`${base}/repository/commits${refQuery}`}
        className={navClass}
      >
        <GitCommit className="size-4" strokeWidth={1.5} />
        Commits
      </NavLink>
      <NavLink to={`${base}/repository/compare`} className={navClass}>
        <GitCompareArrows className="size-4" strokeWidth={1.5} />
        Compare
      </NavLink>
      <NavLink to={`${base}/releases?tab=tags`} className={navClass}>
        <Tag className="size-4" strokeWidth={1.5} />
        Tags
      </NavLink>
    </nav>
  );
}
