import * as AvatarPrimitive from "@radix-ui/react-avatar";
import type * as React from "react";
import { cn, initials } from "@/lib/utils";

export function Avatar({
  name,
  src,
  className,
}: {
  name: string;
  src?: string | null;
  className?: string;
}) {
  const safeSrc =
    src && src.startsWith("/") && !src.startsWith("//") ? src : null;

  return (
    <AvatarPrimitive.Root
      className={cn(
        "relative flex size-8 shrink-0 overflow-hidden rounded-full border border-line bg-canvas",
        className
      )}
    >
      {safeSrc ? (
        <AvatarPrimitive.Image
          src={safeSrc}
          alt={name}
          className="size-full object-cover"
        />
      ) : null}
      <AvatarPrimitive.Fallback
        className="flex size-full items-center justify-center bg-accent-soft text-[10px] font-semibold text-accent-strong"
        delayMs={safeSrc ? 300 : 0}
      >
        {initials(name)}
      </AvatarPrimitive.Fallback>
    </AvatarPrimitive.Root>
  );
}

export type AvatarProps = React.ComponentProps<typeof Avatar>;
