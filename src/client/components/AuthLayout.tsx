import {
  ArrowRight,
  CheckCircle2,
  GitBranch,
  GitPullRequest,
} from "lucide-react";
import type { ReactNode } from "react";
import { Link } from "react-router-dom";
import { useAppName } from "@/lib/meta";

function ReviewPreview() {
  return (
    <div className="mt-10 max-w-md rounded-xl border border-white/10 bg-[#19191c] p-5">
      <div className="flex items-center gap-2.5">
        <GitPullRequest
          className="size-4 shrink-0 text-[#4cc38a]"
          strokeWidth={1.5}
        />
        <span className="truncate text-sm font-medium text-[#ededef]">
          Add webhook retry with backoff
        </span>
        <span className="ml-auto shrink-0 font-mono text-xs tabular-nums text-[#85858f]">
          !42
        </span>
      </div>
      <div className="mt-3 flex items-center gap-2 font-mono text-xs text-[#a1a1aa]">
        <GitBranch className="size-3.5 shrink-0" strokeWidth={1.5} />
        <span>feature/retries</span>
        <ArrowRight
          className="size-3.5 shrink-0 text-[#85858f]"
          strokeWidth={1.5}
        />
        <span>main</span>
      </div>
      <div className="mt-4 flex items-center justify-between border-t border-white/10 pt-3">
        <span className="flex items-center gap-1.5 text-xs text-[#a1a1aa]">
          <CheckCircle2 className="size-4 text-[#4cc38a]" strokeWidth={1.5} />2
          approvals
        </span>
        <span className="font-mono text-xs tabular-nums">
          <span className="text-[#4cc38a]">+48</span>{" "}
          <span className="text-[#e56b63]">−12</span>
        </span>
      </div>
    </div>
  );
}

export function AuthLayout({
  children,
  title,
  subtitle,
}: {
  children: ReactNode;
  title: string;
  subtitle: string;
}) {
  const appName = useAppName();
  return (
    <div className="min-h-screen lg:grid lg:grid-cols-[1.05fr_0.95fr]">
      <aside className="relative hidden overflow-hidden bg-[#131315] p-10 text-[#ededef] lg:flex lg:flex-col">
        <Link to="/" className="relative flex items-center gap-2.5">
          <img src="/mark.svg" alt="" className="size-8 rounded-lg" />
          <span className="text-base font-semibold text-[#ededef]">
            {appName}
          </span>
        </Link>

        <div className="relative my-auto max-w-xl py-16">
          <p className="mb-4 font-mono text-xs text-[#ef9d55]">
            Code · Issues · Reviews
          </p>
          <h1 className="text-balance text-4xl font-medium leading-[1.08] tracking-[-0.025em] xl:text-5xl">
            Git repositories, issues, and reviews on Cloudflare
          </h1>
          <p className="mt-5 max-w-md text-[15px] leading-7 text-[#a1a1aa]">
            Groups, projects, merge requests, and releases backed by Cloudflare
            Artifacts and D1
          </p>

          <ReviewPreview />
        </div>

        <p className="relative font-mono text-xs text-[#85858f]">
          Cloudflare Workers · Artifacts · D1
        </p>
      </aside>

      <main className="flex min-h-screen items-center justify-center px-6 py-12 sm:px-8">
        <div className="w-full max-w-[400px]">
          <div className="mb-10 flex items-center gap-2.5 lg:hidden">
            <img src="/mark.svg" alt="" className="size-8 rounded-lg" />
            <span className="text-base font-semibold text-ink">{appName}</span>
          </div>

          <div className="mb-8">
            <h2 className="text-2xl font-medium tracking-[-0.02em] text-ink">
              {title}
            </h2>
            <p className="mt-2 text-sm leading-6 text-muted">{subtitle}</p>
          </div>
          {children}
        </div>
      </main>
    </div>
  );
}
