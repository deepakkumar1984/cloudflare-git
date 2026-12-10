import {
  CircleDot,
  FolderGit2,
  GitBranch,
  GitPullRequest,
  MessageSquare,
  Tag,
  Users,
} from "lucide-react";
import { Link } from "react-router-dom";
import type { DashboardActivity } from "@/lib/types";
import { relativeTime } from "@/lib/utils";

function activityMeta(activity: DashboardActivity): {
  icon: typeof CircleDot;
  label: string;
  to: string | null;
} {
  const projectBase =
    activity.groupSlug && activity.projectSlug
      ? `/groups/${activity.groupSlug}/${activity.projectSlug}`
      : null;

  switch (activity.action) {
    case "push":
      return {
        icon: GitBranch,
        label: "pushed commits",
        to: projectBase ? `${projectBase}/repository/commits` : null,
      };
    case "branch.created":
      return {
        icon: GitBranch,
        label:
          typeof activity.metadata.branch === "string"
            ? `created branch ${activity.metadata.branch}`
            : "created a branch",
        to: projectBase ? `${projectBase}/repository/branches` : null,
      };
    case "branch.deleted":
      return {
        icon: GitBranch,
        label:
          typeof activity.metadata.branch === "string"
            ? `deleted branch ${activity.metadata.branch}`
            : "deleted a branch",
        to: projectBase ? `${projectBase}/repository/branches` : null,
      };
    case "issue.opened":
    case "issue.closed":
    case "issue.reopened":
    case "issue.comment":
      return {
        icon: activity.action === "issue.comment" ? MessageSquare : CircleDot,
        label:
          activity.action === "issue.opened"
            ? "opened an issue"
            : activity.action === "issue.closed"
              ? "closed an issue"
              : activity.action === "issue.comment"
                ? "commented on an issue"
                : "reopened an issue",
        to:
          projectBase && activity.targetIid
            ? `${projectBase}/issues/${activity.targetIid}`
            : null,
      };
    case "mr.opened":
    case "mr.merged":
    case "mr.closed":
    case "mr.approved":
    case "mr.reopened":
    case "mr.updated":
    case "mr.deleted":
    case "mr.comment":
      return {
        icon: activity.action === "mr.comment" ? MessageSquare : GitPullRequest,
        label:
          activity.action === "mr.comment"
            ? "commented on a merge request"
            : activity.action === "mr.opened"
              ? "opened a merge request"
              : activity.action === "mr.merged"
                ? "merged a merge request"
                : activity.action === "mr.approved"
                  ? "reviewed a merge request"
                  : activity.action === "mr.reopened"
                    ? "reopened a merge request"
                    : activity.action === "mr.updated"
                      ? "updated a merge request"
                      : activity.action === "mr.deleted"
                        ? "deleted a merge request"
                        : "closed a merge request",
        to:
          activity.action === "mr.deleted"
            ? projectBase
              ? `${projectBase}/merge_requests`
              : null
            : projectBase && activity.targetIid
              ? `${projectBase}/merge_requests/${activity.targetIid}`
              : null,
      };
    case "release.created":
    case "release.updated":
    case "release.deleted":
      return {
        icon: Tag,
        label:
          activity.action === "release.created"
            ? "published a release"
            : activity.action === "release.updated"
              ? "updated a release"
              : "deleted a release",
        to: projectBase ? `${projectBase}/releases` : null,
      };
    case "project.created":
    case "project.imported":
    case "project.reimported":
      return {
        icon: FolderGit2,
        label:
          activity.action === "project.imported"
            ? "imported a repository"
            : activity.action === "project.reimported"
              ? "re-imported a repository"
              : "created a project",
        to: projectBase,
      };
    case "project.import_failed":
      return {
        icon: FolderGit2,
        label: "repository import failed",
        to: projectBase,
      };
    case "group.created":
      return {
        icon: Users,
        label: "created a group",
        to: activity.groupSlug ? `/groups/${activity.groupSlug}` : null,
      };
    default:
      return {
        icon: CircleDot,
        label: activity.action.replaceAll(".", " ").replaceAll("_", " "),
        to: projectBase,
      };
  }
}

export function ActivityFeed({
  activity,
  emptyMessage = "No activity yet",
  showProject = true,
}: {
  activity: DashboardActivity[];
  emptyMessage?: string;
  showProject?: boolean;
}) {
  if (activity.length === 0) {
    return (
      <p className="px-5 py-8 text-center text-[13px] text-muted">
        {emptyMessage}
      </p>
    );
  }

  return (
    <div className="divide-y divide-line">
      {activity.map((item) => {
        const meta = activityMeta(item);
        const Icon = meta.icon;
        const content = (
          <>
            <Icon
              className="mt-0.5 size-4 shrink-0 text-faint"
              strokeWidth={1.5}
            />
            <div className="min-w-0 flex-1">
              <p className="text-[13px] leading-5 text-muted">
                <span className="font-medium text-ink">
                  {item.actorName || "System"}
                </span>{" "}
                {meta.label}
                {showProject && item.projectName ? (
                  <>
                    {" "}
                    in{" "}
                    <span className="font-medium text-ink">
                      {item.projectName}
                    </span>
                  </>
                ) : null}
              </p>
              <p className="mt-1 text-xs tabular-nums text-faint">
                {relativeTime(item.createdAt)}
              </p>
            </div>
          </>
        );
        return meta.to ? (
          <Link
            key={item.id}
            to={meta.to}
            className="flex items-start gap-3 px-5 py-3 transition-colors hover:bg-elevated/60"
          >
            {content}
          </Link>
        ) : (
          <div key={item.id} className="flex items-start gap-3 px-5 py-3">
            {content}
          </div>
        );
      })}
    </div>
  );
}
