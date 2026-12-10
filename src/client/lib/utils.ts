import { clsx, type ClassValue } from "clsx";
import { format, formatDistanceToNowStrict, parseISO } from "date-fns";
import { twMerge } from "tailwind-merge";

export function cn(...inputs: ClassValue[]): string {
  return twMerge(clsx(inputs));
}

export function initials(name: string | null | undefined): string {
  const value = (name || "?").trim();
  const parts = value.split(/\s+/).filter(Boolean);
  if (parts.length === 0) return "?";
  if (parts.length === 1) return parts[0]!.slice(0, 2).toUpperCase();
  return `${parts[0]![0] ?? ""}${parts.at(-1)![0] ?? ""}`.toUpperCase();
}

export function relativeTime(value: string | Date | null | undefined): string {
  if (!value) return "—";
  const date = typeof value === "string" ? parseISO(value) : value;
  if (Number.isNaN(date.getTime())) return "—";
  return `${formatDistanceToNowStrict(date)} ago`;
}

export function shortDate(value: string | Date | null | undefined): string {
  if (!value) return "—";
  const date = typeof value === "string" ? parseISO(value) : value;
  if (Number.isNaN(date.getTime())) return "—";
  return format(date, "MMM d, yyyy");
}

export function dateTime(value: string | Date | null | undefined): string {
  if (!value) return "—";
  const date = typeof value === "string" ? parseISO(value) : value;
  if (Number.isNaN(date.getTime())) return "—";
  return format(date, "MMM d, yyyy, HH:mm");
}

export function pluralize(
  count: number,
  singular: string,
  plural?: string
): string {
  return count === 1 ? singular : (plural ?? `${singular}s`);
}

export async function copyText(value: string): Promise<void> {
  if (navigator.clipboard?.writeText) {
    await navigator.clipboard.writeText(value);
    return;
  }
  const textarea = document.createElement("textarea");
  textarea.value = value;
  textarea.style.position = "fixed";
  textarea.style.opacity = "0";
  document.body.appendChild(textarea);
  textarea.select();
  document.execCommand("copy");
  textarea.remove();
}

export function roleTone(
  role: string | null | undefined
): "neutral" | "accent" | "green" | "blue" {
  switch (role) {
    case "owner":
      return "accent";
    case "maintainer":
      return "blue";
    case "developer":
      return "green";
    default:
      return "neutral";
  }
}

export function slugPreview(value: string): string {
  return value
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, "-")
    .replace(/^-+|-+$/g, "")
    .slice(0, 50);
}

export function capitalize(value: string | null | undefined): string {
  if (!value) return "";
  return value.charAt(0).toUpperCase() + value.slice(1);
}

export function formatRole(role: string | null | undefined): string {
  if (!role) return "Read only";
  return capitalize(role);
}

export function formatVisibility(
  visibility: string | null | undefined
): string {
  if (!visibility) return "Private";
  return capitalize(visibility);
}

export function formatProvisioningState(
  state: "pending" | "ready" | "failed" | string
): string {
  switch (state) {
    case "ready":
      return "Ready";
    case "pending":
      return "Setting up";
    case "failed":
      return "Setup failed";
    default:
      return capitalize(state);
  }
}

export function formatWorkState(state: string): string {
  switch (state) {
    case "opened":
      return "Open";
    case "closed":
      return "Closed";
    case "merged":
      return "Merged";
    case "active":
      return "Active";
    default:
      return capitalize(state);
  }
}
