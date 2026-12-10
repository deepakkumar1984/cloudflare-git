import { cva, type VariantProps } from "class-variance-authority";
import type * as React from "react";
import { cn } from "@/lib/utils";

const badgeVariants = cva(
  "inline-flex items-center gap-1 rounded-md border px-2 py-0.5 text-xs font-medium leading-4 tabular-nums",
  {
    variants: {
      tone: {
        neutral: "border-line bg-elevated text-muted",
        accent: "border-accent/25 bg-accent-soft text-accent-strong",
        green: "border-green/25 bg-green-soft text-green",
        red: "border-red/25 bg-red-soft text-red",
        blue: "border-blue/25 bg-blue-soft text-blue",
        outline: "border-line-strong bg-transparent text-muted",
      },
    },
    defaultVariants: {
      tone: "neutral",
    },
  }
);

export interface BadgeProps
  extends
    React.HTMLAttributes<HTMLSpanElement>,
    VariantProps<typeof badgeVariants> {}

export function Badge({ className, tone, ...props }: BadgeProps) {
  return <span className={cn(badgeVariants({ tone }), className)} {...props} />;
}
