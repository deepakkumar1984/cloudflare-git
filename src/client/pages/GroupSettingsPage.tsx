import { useMutation, useQueryClient } from "@tanstack/react-query";
import {
  Archive,
  ArchiveRestore,
  ArrowLeft,
  Loader2,
  Lock,
  ShieldAlert,
  Trash2,
  Users,
} from "lucide-react";
import { useEffect, useState, type FormEvent } from "react";
import { Link, useNavigate, useParams } from "react-router-dom";
import { toast } from "sonner";
import { useConfirm } from "@/components/ConfirmDialog";
import { ErrorState } from "@/components/FeedbackState";
import { PageHeader } from "@/components/PageHeader";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import {
  Card,
  CardContent,
  CardDescription,
  CardHeader,
  CardTitle,
} from "@/components/ui/card";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { Textarea } from "@/components/ui/textarea";
import { api, errorMessage } from "@/lib/api";
import { useGroup } from "@/lib/queries";
import { cn } from "@/lib/utils";

export function GroupSettingsPage() {
  const { groupSlug = "" } = useParams();
  const navigate = useNavigate();
  const confirm = useConfirm();
  const groupQuery = useGroup(groupSlug);
  const queryClient = useQueryClient();
  const group = groupQuery.data?.group;
  const [name, setName] = useState("");
  const [description, setDescription] = useState("");
  const [visibility, setVisibility] = useState<"private" | "internal">(
    "private"
  );

  useEffect(() => {
    if (!group) return;
    setName(group.name);
    setDescription(group.description);
    setVisibility(group.visibility);
  }, [group]);

  async function refresh() {
    await Promise.all([
      queryClient.invalidateQueries({ queryKey: ["group", groupSlug] }),
      queryClient.invalidateQueries({ queryKey: ["me"] }),
    ]);
  }

  const save = useMutation({
    mutationFn: () =>
      api.patch(`/groups/${groupSlug}`, { name, description, visibility }),
    onSuccess: async () => {
      toast.success("Group updated");
      await refresh();
    },
    onError: (error) => toast.error(errorMessage(error)),
  });

  const archive = useMutation({
    mutationFn: () => api.post(`/groups/${groupSlug}/archive`),
    onSuccess: async () => {
      toast.success("Group archived");
      await refresh();
    },
    onError: (error) => toast.error(errorMessage(error)),
  });

  const unarchive = useMutation({
    mutationFn: () => api.post(`/groups/${groupSlug}/unarchive`),
    onSuccess: async () => {
      toast.success("Group restored");
      await refresh();
    },
    onError: (error) => toast.error(errorMessage(error)),
  });

  const remove = useMutation({
    mutationFn: () => api.delete(`/groups/${groupSlug}`),
    onSuccess: async () => {
      toast.success("Group deleted");
      await queryClient.invalidateQueries({ queryKey: ["me"] });
      navigate("/groups");
    },
    onError: (error) => toast.error(errorMessage(error)),
  });

  if (groupQuery.isLoading) {
    return <div className="h-72 rounded-xl bg-elevated" />;
  }

  if (!group) {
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

  if (!group.canManage) {
    return (
      <ErrorState
        title="Owner access required"
        description="Only group owners can change these settings."
        action={
          <Button asChild variant="secondary">
            <Link to={`/groups/${groupSlug}`}>Back to group</Link>
          </Button>
        }
      />
    );
  }

  return (
    <div className="space-y-6">
      <PageHeader
        breadcrumb={
          <Link
            to={`/groups/${groupSlug}`}
            className="inline-flex min-h-9 items-center gap-1.5 text-xs font-medium text-muted hover:text-ink"
          >
            <ArrowLeft className="size-3.5" strokeWidth={1.5} />
            {group.name}
          </Link>
        }
        title="Group settings"
        description="Manage group metadata, visibility, and lifecycle options"
      />

      {group.archivedAt ? (
        <div className="rounded-xl border border-red/20 bg-red-soft px-4 py-3 text-sm text-red">
          This group is archived. Restore it to make changes to its projects.
        </div>
      ) : null}

      <div className="grid gap-6 lg:grid-cols-[minmax(0,1.25fr)_minmax(340px,0.85fr)]">
        <Card className="h-fit">
          <CardHeader>
            <CardTitle>General</CardTitle>
            <CardDescription>
              Group identity and default access level
            </CardDescription>
          </CardHeader>
          <CardContent>
            <form
              onSubmit={(event: FormEvent) => {
                event.preventDefault();
                save.mutate();
              }}
              className="space-y-4"
            >
              <div className="grid gap-4 sm:grid-cols-2">
                <div className="space-y-1.5">
                  <Label htmlFor="group-name">Name</Label>
                  <Input
                    id="group-name"
                    value={name}
                    onChange={(event) => setName(event.target.value)}
                    required
                  />
                </div>
                <div className="space-y-1.5">
                  <Label htmlFor="group-path">URL path</Label>
                  <Input
                    id="group-path"
                    value={group.slug}
                    disabled
                    className="font-mono text-xs"
                  />
                </div>
              </div>

              <div className="space-y-1.5">
                <Label htmlFor="group-description">Description</Label>
                <Textarea
                  id="group-description"
                  value={description}
                  onChange={(event) => setDescription(event.target.value)}
                  rows={3}
                />
              </div>

              <div className="space-y-2">
                <Label>Visibility</Label>
                <div className="grid grid-cols-2 gap-2.5 sm:max-w-sm">
                  {(
                    [
                      { value: "private", label: "Private", icon: Lock },
                      { value: "internal", label: "Internal", icon: Users },
                    ] as const
                  ).map((option) => (
                    <button
                      key={option.value}
                      type="button"
                      disabled={group.personal && option.value === "internal"}
                      onClick={() => setVisibility(option.value)}
                      className={cn(
                        "flex h-11 items-center justify-center gap-2 rounded-lg border px-3 text-sm font-medium transition-colors disabled:cursor-not-allowed disabled:opacity-40",
                        visibility === option.value
                          ? "border-accent bg-accent-soft text-accent-strong"
                          : "border-line bg-surface text-muted hover:text-ink"
                      )}
                    >
                      <option.icon className="size-4" strokeWidth={1.5} />
                      {option.label}
                    </button>
                  ))}
                </div>
              </div>

              <div className="flex items-center justify-between gap-3 border-t border-line pt-4">
                <p className="text-xs text-faint">
                  Group paths are fixed after creation
                </p>
                <Button
                  type="submit"
                  variant="primary"
                  disabled={save.isPending}
                >
                  {save.isPending ? (
                    <Loader2 className="size-4 animate-spin" />
                  ) : null}
                  Save changes
                </Button>
              </div>
            </form>
          </CardContent>
        </Card>

        <div className="space-y-5">
          {group.personal ? (
            <Card>
              <CardHeader>
                <CardTitle className="flex items-center gap-2">
                  Personal group
                  <Badge tone="outline">Fixed</Badge>
                </CardTitle>
              </CardHeader>
              <CardContent>
                <p className="text-sm leading-6 text-muted">
                  Your personal group is tied to your account and cannot be
                  archived, deleted, or shared.
                </p>
              </CardContent>
            </Card>
          ) : (
            <Card className="border-red/25">
              <CardHeader className="py-4">
                <CardTitle className="flex items-center gap-2 text-red">
                  <ShieldAlert className="size-4" strokeWidth={1.5} />
                  Danger zone
                </CardTitle>
              </CardHeader>
              <CardContent className="divide-y divide-line p-0">
                <div className="flex items-center justify-between gap-4 px-6 py-4">
                  <div className="min-w-0">
                    <p className="text-sm font-medium text-ink">
                      {group.archivedAt ? "Restore group" : "Archive group"}
                    </p>
                    <p className="text-xs text-muted">
                      {group.archivedAt
                        ? "Re-enable edits across all projects in this group"
                        : "Make this group and its projects read-only"}
                    </p>
                  </div>
                  {group.archivedAt ? (
                    <Button
                      variant="secondary"
                      className="shrink-0"
                      onClick={() => unarchive.mutate()}
                      disabled={unarchive.isPending}
                    >
                      {unarchive.isPending ? (
                        <Loader2 className="size-4 animate-spin" />
                      ) : (
                        <ArchiveRestore className="size-4" strokeWidth={1.5} />
                      )}
                      Restore
                    </Button>
                  ) : (
                    <Button
                      variant="secondary"
                      className="shrink-0 border-red/30 text-red hover:bg-red-soft"
                      onClick={() => {
                        void confirm({
                          title: "Archive this group?",
                          description:
                            "Projects in this group become read-only. Nothing is deleted.",
                          confirmLabel: "Archive group",
                          tone: "danger",
                        }).then((accepted) => {
                          if (accepted) archive.mutate();
                        });
                      }}
                      disabled={archive.isPending}
                    >
                      {archive.isPending ? (
                        <Loader2 className="size-4 animate-spin" />
                      ) : (
                        <Archive className="size-4" strokeWidth={1.5} />
                      )}
                      Archive
                    </Button>
                  )}
                </div>

                <div className="flex items-center justify-between gap-4 px-6 py-4">
                  <div className="min-w-0">
                    <p className="text-sm font-medium text-ink">Delete group</p>
                    <p className="text-xs text-muted">
                      Permanently removes this group and every project in it
                    </p>
                  </div>
                  <Button
                    variant="danger"
                    className="shrink-0"
                    disabled={remove.isPending}
                    onClick={() => {
                      void confirm({
                        title: `Delete ${group.name}?`,
                        description:
                          "This cannot be undone. The group, all projects, and all Git history stored here are permanently removed.",
                        confirmLabel: "Delete group",
                        tone: "danger",
                        match: group.slug,
                      }).then((accepted) => {
                        if (accepted) remove.mutate();
                      });
                    }}
                  >
                    {remove.isPending ? (
                      <Loader2 className="size-4 animate-spin" />
                    ) : (
                      <Trash2 className="size-4" strokeWidth={1.5} />
                    )}
                    Delete
                  </Button>
                </div>
              </CardContent>
            </Card>
          )}
        </div>
      </div>
    </div>
  );
}
