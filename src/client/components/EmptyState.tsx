import type { LucideIcon } from "lucide-react";
import type { ReactNode } from "react";
import { cn } from "@/lib/utils";

export function EmptyState({
  icon: Icon,
  title,
  description,
  action,
  className,
}: {
  icon: LucideIcon;
  title: string;
  description?: ReactNode;
  action?: ReactNode;
  className?: string;
}) {
  return (
    <div
      className={cn(
        "flex flex-col items-center justify-center rounded-xl border border-dashed border-line px-6 py-12 text-center",
        className
      )}
    >
      <Icon className="size-5 text-faint" strokeWidth={1.5} />
      <h3 className="mt-3 text-sm font-medium text-ink">{title}</h3>
      {description ? (
        <div className="mt-1 max-w-sm text-[13px] leading-5 text-muted">
          {description}
        </div>
      ) : null}
      {action ? <div className="mt-4">{action}</div> : null}
    </div>
  );
}
