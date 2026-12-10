import { AlertTriangle, RefreshCw } from "lucide-react";
import type { ReactNode } from "react";
import { Button } from "@/components/ui/button";
import { cn } from "@/lib/utils";

export function ErrorState({
  title = "Something went wrong",
  description,
  onRetry,
  action,
  className,
}: {
  title?: string;
  description?: ReactNode;
  onRetry?: () => void;
  action?: ReactNode;
  className?: string;
}) {
  return (
    <div
      role="alert"
      className={cn(
        "flex flex-col items-center justify-center rounded-xl border border-red/20 bg-red-soft/40 px-6 py-12 text-center",
        className
      )}
    >
      <span className="flex size-10 items-center justify-center rounded-xl border border-red/20 bg-surface text-red">
        <AlertTriangle className="size-4" strokeWidth={1.5} />
      </span>
      <h3 className="mt-4 text-sm font-medium text-ink">{title}</h3>
      {description ? (
        <p className="mt-1.5 max-w-md text-[13px] leading-5 text-muted">
          {description}
        </p>
      ) : null}
      {onRetry ? (
        <Button
          type="button"
          variant="secondary"
          className="mt-5"
          onClick={onRetry}
        >
          <RefreshCw className="size-4" strokeWidth={1.5} />
          Try again
        </Button>
      ) : action ? (
        <div className="mt-5">{action}</div>
      ) : null}
    </div>
  );
}

export function ListSkeleton({ rows = 4 }: { rows?: number }) {
  return (
    <div className="divide-y divide-line overflow-hidden rounded-xl border border-line bg-surface shadow-card">
      {Array.from({ length: rows }, (_, index) => (
        <div key={index} className="flex items-center gap-3 px-5 py-4">
          <div className="size-8 shrink-0 rounded-lg bg-elevated" />
          <div className="min-w-0 flex-1 space-y-2">
            <div className="h-4 w-56 max-w-[70%] rounded bg-elevated" />
            <div className="h-3 w-36 max-w-[45%] rounded bg-elevated" />
          </div>
        </div>
      ))}
    </div>
  );
}
