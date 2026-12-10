import type { ReactNode } from "react";
import { cn } from "@/lib/utils";

export function PageHeader({
  title,
  meta,
  description,
  breadcrumb,
  actions,
  className,
}: {
  title: ReactNode;
  meta?: ReactNode;
  description?: ReactNode;
  breadcrumb?: ReactNode;
  actions?: ReactNode;
  className?: string;
}) {
  return (
    <header
      className={cn(
        "flex flex-col justify-between gap-4 sm:flex-row sm:items-center",
        className
      )}
    >
      <div className="min-w-0">
        {breadcrumb ? <div className="mb-2">{breadcrumb}</div> : null}
        <div className="flex flex-wrap items-baseline gap-2.5">
          <h1 className="text-2xl font-medium tracking-[-0.02em] text-ink">
            {title}
          </h1>
          {meta ? (
            <span className="font-mono text-xs tabular-nums text-faint">
              {meta}
            </span>
          ) : null}
        </div>
        {description ? (
          <p className="mt-1 text-sm leading-6 text-muted">{description}</p>
        ) : null}
      </div>
      {actions ? (
        <div className="flex shrink-0 flex-wrap items-center gap-2">
          {actions}
        </div>
      ) : null}
    </header>
  );
}
