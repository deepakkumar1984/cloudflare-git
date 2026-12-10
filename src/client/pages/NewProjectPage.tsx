import { useMutation, useQueryClient } from "@tanstack/react-query";
import {
  ArrowLeft,
  GitBranch,
  GitFork,
  Loader2,
  Lock,
  Users,
} from "lucide-react";
import { useState, type FormEvent } from "react";
import { Link, useNavigate, useParams } from "react-router-dom";
import { ErrorState } from "@/components/FeedbackState";
import { PageHeader } from "@/components/PageHeader";
import { Button } from "@/components/ui/button";
import { Card, CardContent } from "@/components/ui/card";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { Textarea } from "@/components/ui/textarea";
import { api, errorMessage } from "@/lib/api";
import { useGroup } from "@/lib/queries";
import type { ProjectSummary } from "@/lib/types";
import { cn, slugPreview } from "@/lib/utils";

export function NewProjectPage() {
  const { groupSlug = "" } = useParams();
  const { data, isLoading, error } = useGroup(groupSlug);
  const navigate = useNavigate();
  const queryClient = useQueryClient();
  const [name, setName] = useState("");
  const [slug, setSlug] = useState("");
  const [slugTouched, setSlugTouched] = useState(false);
  const [description, setDescription] = useState("");
  const [visibility, setVisibility] = useState<"private" | "internal">(
    "private"
  );
  const [defaultBranch, setDefaultBranch] = useState("main");
  const [submitError, setSubmitError] = useState<string | null>(null);

  const mutation = useMutation({
    mutationFn: () =>
      api.post<{ project: ProjectSummary }>(`/groups/${groupSlug}/projects`, {
        name,
        slug,
        description,
        visibility,
        defaultBranch,
      }),
    onSuccess: async ({ project }) => {
      await queryClient.invalidateQueries({ queryKey: ["group", groupSlug] });
      await queryClient.invalidateQueries({ queryKey: ["me"] });
      await queryClient.invalidateQueries({ queryKey: ["dashboard"] });
      navigate(`/groups/${groupSlug}/${project.slug}`, { replace: true });
    },
    onError: (cause) => setSubmitError(errorMessage(cause)),
  });

  function submit(event: FormEvent) {
    event.preventDefault();
    setSubmitError(null);
    mutation.mutate();
  }

  if (isLoading) {
    return <div className="h-72 rounded-xl bg-elevated" />;
  }

  if (error || !data) {
    return (
      <ErrorState
        title="Group not found"
        action={
          <Button asChild variant="secondary">
            <Link to="/groups">Back to groups</Link>
          </Button>
        }
      />
    );
  }

  const { group } = data;
  if (!group.canCreateProject) {
    return (
      <ErrorState
        title="You cannot create projects here"
        description="Ask a group owner or maintainer for access."
        action={
          <Button asChild variant="secondary">
            <Link to={`/groups/${groupSlug}`}>Back to group</Link>
          </Button>
        }
      />
    );
  }

  const internalAllowed = group.visibility === "internal";

  return (
    <div className="space-y-6">
      <PageHeader
        breadcrumb={
          <Link
            to={`/groups/${groupSlug}`}
            className="inline-flex min-h-9 items-center gap-1.5 text-xs font-medium text-muted transition-colors hover:text-ink"
          >
            <ArrowLeft className="size-3.5" strokeWidth={1.5} />
            {group.name}
          </Link>
        }
        title="New project"
        meta={group.slug}
        description="Create a blank repository with issues, boards, and merge requests"
        actions={
          <Button asChild variant="secondary">
            <Link to={`/groups/${groupSlug}/projects/import`}>
              <GitFork className="size-4" strokeWidth={1.5} />
              Import instead
            </Link>
          </Button>
        }
      />

      <form
        onSubmit={submit}
        className="grid gap-6 lg:grid-cols-[minmax(0,1.35fr)_minmax(320px,0.85fr)]"
      >
        <Card className="h-fit">
          <CardContent className="space-y-5">
            <div className="space-y-1.5">
              <Label htmlFor="project-name">Project name</Label>
              <Input
                id="project-name"
                required
                autoFocus
                maxLength={100}
                value={name}
                onChange={(event) => {
                  const value = event.target.value;
                  setName(value);
                  if (!slugTouched) setSlug(slugPreview(value));
                }}
                placeholder="API gateway"
              />
            </div>

            <div className="grid gap-4 sm:grid-cols-2">
              <div className="space-y-1.5">
                <Label htmlFor="project-slug">URL path</Label>
                <Input
                  id="project-slug"
                  required
                  value={slug}
                  onChange={(event) => {
                    setSlugTouched(true);
                    setSlug(slugPreview(event.target.value));
                  }}
                  className="font-mono text-sm"
                  pattern="[a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?"
                />
                <p className="font-mono text-xs text-faint">
                  {group.slug}/{slug || "project"}
                </p>
              </div>

              <div className="space-y-1.5">
                <Label htmlFor="default-branch">Default branch</Label>
                <div className="relative">
                  <GitBranch
                    className="pointer-events-none absolute left-3.5 top-1/2 size-4 -translate-y-1/2 text-faint"
                    strokeWidth={1.5}
                  />
                  <Input
                    id="default-branch"
                    required
                    value={defaultBranch}
                    onChange={(event) => setDefaultBranch(event.target.value)}
                    className="pl-10 font-mono text-sm"
                  />
                </div>
              </div>
            </div>

            <div className="space-y-1.5">
              <Label htmlFor="project-description">Description</Label>
              <Textarea
                id="project-description"
                rows={3}
                maxLength={2000}
                value={description}
                onChange={(event) => setDescription(event.target.value)}
                placeholder="What does this project do?"
              />
            </div>

            {submitError ? (
              <p
                role="alert"
                className="rounded-lg border border-red/20 bg-red-soft px-3.5 py-2.5 text-sm text-red"
              >
                {submitError}
              </p>
            ) : null}

            <div className="flex items-center justify-end gap-2 border-t border-line pt-4">
              <Button asChild variant="ghost">
                <Link to={`/groups/${groupSlug}`}>Cancel</Link>
              </Button>
              <Button
                type="submit"
                variant="primary"
                disabled={mutation.isPending || !name || !slug}
              >
                {mutation.isPending ? (
                  <Loader2 className="size-4 animate-spin" />
                ) : null}
                Create project
              </Button>
            </div>
          </CardContent>
        </Card>

        <Card className="h-fit">
          <CardContent className="space-y-4">
            <fieldset className="space-y-3">
              <legend className="text-[15px] font-medium text-ink">
                Visibility
              </legend>
              <p className="text-xs leading-5 text-muted">
                Choose who can view code, issues, and merge requests in this
                project.
              </p>
              <div className="space-y-3 pt-1">
                {[
                  {
                    value: "private" as const,
                    icon: Lock,
                    title: "Private",
                    text: "Only project and group members can view it.",
                  },
                  {
                    value: "internal" as const,
                    icon: Users,
                    title: "Internal",
                    text: "Any signed-in user can view it. Requires an internal group.",
                  },
                ].map((option) => (
                  <button
                    key={option.value}
                    type="button"
                    disabled={option.value === "internal" && !internalAllowed}
                    onClick={() => setVisibility(option.value)}
                    className={cn(
                      "flex w-full items-start gap-3 rounded-xl border p-4 text-left transition-colors disabled:cursor-not-allowed disabled:opacity-45",
                      visibility === option.value
                        ? "border-accent bg-accent-soft/50"
                        : "border-line bg-surface hover:border-line-strong"
                    )}
                  >
                    <option.icon
                      className={cn(
                        "mt-0.5 size-4 shrink-0",
                        visibility === option.value
                          ? "text-accent"
                          : "text-muted"
                      )}
                      strokeWidth={1.5}
                    />
                    <span>
                      <span className="block text-sm font-medium text-ink">
                        {option.title}
                      </span>
                      <span className="mt-0.5 block text-xs leading-5 text-muted">
                        {option.text}
                      </span>
                    </span>
                  </button>
                ))}
              </div>
            </fieldset>
          </CardContent>
        </Card>
      </form>
    </div>
  );
}
