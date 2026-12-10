import { useMutation, useQueryClient } from "@tanstack/react-query";
import { ArrowLeft, Loader2, Lock, Users } from "lucide-react";
import { useState, type FormEvent } from "react";
import { Link, useNavigate } from "react-router-dom";
import { PageHeader } from "@/components/PageHeader";
import { Button } from "@/components/ui/button";
import { Card, CardContent } from "@/components/ui/card";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { Textarea } from "@/components/ui/textarea";
import { api, errorMessage } from "@/lib/api";
import type { GroupSummary } from "@/lib/types";
import { cn, slugPreview } from "@/lib/utils";

export function NewGroupPage() {
  const navigate = useNavigate();
  const queryClient = useQueryClient();
  const [name, setName] = useState("");
  const [slug, setSlug] = useState("");
  const [slugTouched, setSlugTouched] = useState(false);
  const [description, setDescription] = useState("");
  const [visibility, setVisibility] = useState<"private" | "internal">(
    "private"
  );
  const [error, setError] = useState<string | null>(null);

  const mutation = useMutation({
    mutationFn: () =>
      api.post<{ group: GroupSummary }>("/groups", {
        name,
        slug,
        description,
        visibility,
      }),
    onSuccess: async ({ group }) => {
      await queryClient.invalidateQueries({ queryKey: ["me"] });
      navigate(`/groups/${group.slug}`, { replace: true });
    },
    onError: (cause) => setError(errorMessage(cause)),
  });

  function submit(event: FormEvent) {
    event.preventDefault();
    setError(null);
    mutation.mutate();
  }

  return (
    <div className="space-y-6">
      <PageHeader
        breadcrumb={
          <Link
            to="/groups"
            className="inline-flex min-h-9 items-center gap-1.5 text-xs font-medium text-muted transition-colors hover:text-ink"
          >
            <ArrowLeft className="size-3.5" strokeWidth={1.5} />
            Groups
          </Link>
        }
        title="New group"
        description="Group related projects and manage shared member access"
      />

      <form
        onSubmit={submit}
        className="grid gap-6 lg:grid-cols-[minmax(0,1.35fr)_minmax(320px,0.85fr)]"
      >
        <Card className="h-fit">
          <CardContent className="space-y-5">
            <div className="grid gap-4 sm:grid-cols-2">
              <div className="space-y-1.5">
                <Label htmlFor="group-name">Group name</Label>
                <Input
                  id="group-name"
                  required
                  autoFocus
                  maxLength={100}
                  value={name}
                  onChange={(event) => {
                    const value = event.target.value;
                    setName(value);
                    if (!slugTouched) setSlug(slugPreview(value));
                  }}
                  placeholder="Platform team"
                />
              </div>

              <div className="space-y-1.5">
                <Label htmlFor="group-slug">URL path</Label>
                <div className="flex h-11 w-full items-center rounded-lg border border-line bg-surface px-3.5 transition-colors hover:border-line-strong focus-within:border-accent focus-within:ring-2 focus-within:ring-accent/15">
                  <span className="shrink-0 font-mono text-xs text-faint">
                    /groups/
                  </span>
                  <input
                    id="group-slug"
                    required
                    value={slug}
                    onChange={(event) => {
                      setSlugTouched(true);
                      setSlug(slugPreview(event.target.value));
                    }}
                    className="min-w-0 flex-1 bg-transparent font-mono text-sm text-ink outline-none placeholder:text-faint"
                    placeholder="platform"
                    pattern="[a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?"
                  />
                </div>
              </div>
            </div>

            <div className="space-y-1.5">
              <Label htmlFor="group-description">Description</Label>
              <Textarea
                id="group-description"
                rows={4}
                maxLength={2000}
                value={description}
                onChange={(event) => setDescription(event.target.value)}
                placeholder="What belongs in this group?"
              />
            </div>

            {error ? (
              <p
                role="alert"
                className="rounded-lg border border-red/20 bg-red-soft px-3.5 py-2.5 text-sm text-red"
              >
                {error}
              </p>
            ) : null}

            <div className="flex items-center justify-end gap-2 border-t border-line pt-4">
              <Button asChild variant="ghost">
                <Link to="/groups">Cancel</Link>
              </Button>
              <Button
                type="submit"
                variant="primary"
                disabled={mutation.isPending || !name || !slug}
              >
                {mutation.isPending ? (
                  <Loader2 className="size-4 animate-spin" />
                ) : null}
                Create group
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
                Controls who can discover this group and view its repositories.
              </p>
              <div className="space-y-3 pt-1">
                {[
                  {
                    value: "private" as const,
                    icon: Lock,
                    title: "Private",
                    text: "Only group members can see the group and its projects.",
                  },
                  {
                    value: "internal" as const,
                    icon: Users,
                    title: "Internal",
                    text: "Any signed-in user can view the group; only members can write.",
                  },
                ].map((option) => (
                  <button
                    key={option.value}
                    type="button"
                    onClick={() => setVisibility(option.value)}
                    className={cn(
                      "flex w-full items-start gap-3 rounded-xl border p-4 text-left transition-colors",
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
