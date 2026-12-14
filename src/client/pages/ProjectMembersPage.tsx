import { useMutation, useQueryClient } from "@tanstack/react-query";
import { Loader2, Plus, Trash2, UserPlus, Users } from "lucide-react";
import { useState } from "react";
import { Link, useParams } from "react-router-dom";
import { toast } from "sonner";
import { useConfirm } from "@/components/ConfirmDialog";
import { EmptyState } from "@/components/EmptyState";
import { ErrorState, ListSkeleton } from "@/components/FeedbackState";
import { PageHeader } from "@/components/PageHeader";
import { Avatar } from "@/components/ui/avatar";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogTitle,
} from "@/components/ui/dialog";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { Select } from "@/components/ui/select";
import { api, errorMessage } from "@/lib/api";
import { useMe, useProjectMembers } from "@/lib/queries";
import type { Role } from "@shared/constants";
import { ROLE_LABELS, ROLES } from "@shared/constants";
import { formatRole, roleTone } from "@/lib/utils";

export function ProjectMembersPage() {
  const confirm = useConfirm();
  const { groupSlug = "", projectSlug = "" } = useParams();
  const membersQuery = useProjectMembers(groupSlug, projectSlug);
  const me = useMe();
  const queryClient = useQueryClient();
  const [addOpen, setAddOpen] = useState(false);
  const [identifier, setIdentifier] = useState("");
  const [role, setRole] = useState<Role>("reporter");

  const members = membersQuery.data?.members ?? [];
  const canManage = Boolean(membersQuery.data?.canManage);

  async function refresh() {
    await queryClient.invalidateQueries({
      queryKey: ["project", groupSlug, projectSlug, "members"],
    });
  }

  const addMember = useMutation({
    mutationFn: () =>
      api.post(`/groups/${groupSlug}/projects/${projectSlug}/members`, {
        identifier,
        role,
      }),
    onSuccess: async () => {
      toast.success("Direct member added");
      setAddOpen(false);
      setIdentifier("");
      setRole("reporter");
      await refresh();
    },
    onError: (error) => toast.error(errorMessage(error)),
  });

  const updateRole = useMutation({
    mutationFn: ({ userId, nextRole }: { userId: string; nextRole: Role }) =>
      api.patch(
        `/groups/${groupSlug}/projects/${projectSlug}/members/${userId}`,
        { role: nextRole }
      ),
    onSuccess: async () => {
      toast.success("Role updated");
      await refresh();
    },
    onError: (error) => toast.error(errorMessage(error)),
  });

  const removeMember = useMutation({
    mutationFn: (userId: string) =>
      api.delete(
        `/groups/${groupSlug}/projects/${projectSlug}/members/${userId}`
      ),
    onSuccess: async () => {
      toast.success("Direct membership removed");
      await refresh();
    },
    onError: (error) => toast.error(errorMessage(error)),
  });

  return (
    <div className="space-y-5">
      <PageHeader
        title="Members"
        meta={`${members.length} total`}
        description="Inherited group access and direct project collaborators"
        actions={
          <>
            <Button asChild variant="secondary">
              <Link to={`/groups/${groupSlug}/members`}>
                <Users className="size-4" strokeWidth={1.5} />
                Group members
              </Link>
            </Button>
            {canManage ? (
              <Button variant="primary" onClick={() => setAddOpen(true)}>
                <Plus className="size-4" strokeWidth={1.5} />
                Add member
              </Button>
            ) : null}
          </>
        }
      />

      {membersQuery.isLoading ? (
        <ListSkeleton rows={4} />
      ) : membersQuery.error ? (
        <ErrorState
          title="Could not load project members"
          onRetry={() => void membersQuery.refetch()}
        />
      ) : members.length === 0 ? (
        <EmptyState
          icon={Users}
          title="No members have access yet"
          description="Add a direct member or manage access at the group level."
        />
      ) : (
        <div className="overflow-hidden rounded-xl border border-line bg-surface shadow-card">
          <div className="grid grid-cols-[minmax(0,1fr)_150px_140px] gap-3 border-b border-line bg-canvas/50 px-5 py-3 text-xs font-medium text-faint sm:grid-cols-[minmax(0,1fr)_180px_170px]">
            <span>Member</span>
            <span>Effective role</span>
            <span className="text-right">Source</span>
          </div>
          <div className="divide-y divide-line">
            {members.map((member) => {
              const isSelf = member.user.id === me.data?.user.id;
              const direct = member.source === "project";
              return (
                <div
                  key={member.user.id}
                  className="grid grid-cols-[minmax(0,1fr)_150px_140px] items-center gap-3 px-5 py-3.5 sm:grid-cols-[minmax(0,1fr)_180px_170px]"
                >
                  <div className="flex min-w-0 items-center gap-3">
                    <Avatar
                      name={member.user.name}
                      src={member.user.image}
                      className="size-9"
                    />
                    <div className="min-w-0">
                      <p className="truncate text-sm font-medium text-ink">
                        {member.user.name}
                        {isSelf ? (
                          <span className="ml-1.5 text-xs font-normal text-faint">
                            (you)
                          </span>
                        ) : null}
                      </p>
                      <p className="truncate text-xs text-faint">
                        @
                        {member.user.displayUsername ||
                          member.user.username ||
                          "user"}
                      </p>
                    </div>
                  </div>

                  {canManage && direct ? (
                    <Select
                      value={member.role}
                      onChange={(event) =>
                        updateRole.mutate({
                          userId: member.user.id,
                          nextRole: event.target.value as Role,
                        })
                      }
                      disabled={updateRole.isPending}
                      className="text-xs"
                      aria-label={`Role for ${member.user.name}`}
                    >
                      {ROLES.map((value) => (
                        <option key={value} value={value}>
                          {ROLE_LABELS[value]}
                        </option>
                      ))}
                    </Select>
                  ) : (
                    <div>
                      <Badge tone={roleTone(member.role)}>
                        {formatRole(member.role)}
                      </Badge>
                    </div>
                  )}

                  <div className="flex items-center justify-end gap-2">
                    <Badge tone={member.source === "both" ? "blue" : "outline"}>
                      {member.source === "group"
                        ? "Group"
                        : member.source === "both"
                          ? "Group + Direct"
                          : "Direct"}
                    </Badge>
                    {canManage && direct && !isSelf ? (
                      <Button
                        variant="ghost"
                        size="icon"
                        aria-label={`Remove ${member.user.name}`}
                        onClick={() => {
                          void confirm({
                            title: `Remove ${member.user.name}?`,
                            description:
                              "Removes their direct project membership. Access inherited from the group stays.",
                            confirmLabel: "Remove member",
                            tone: "danger",
                          }).then((accepted) => {
                            if (accepted) removeMember.mutate(member.user.id);
                          });
                        }}
                      >
                        <Trash2 className="size-4" strokeWidth={1.5} />
                      </Button>
                    ) : null}
                  </div>
                </div>
              );
            })}
          </div>
        </div>
      )}

      <Dialog open={addOpen} onOpenChange={setAddOpen}>
        <DialogContent>
          <DialogHeader>
            <DialogTitle>Add a direct member</DialogTitle>
            <DialogDescription>
              Direct membership can grant a higher role than inherited group
              access.
            </DialogDescription>
          </DialogHeader>
          <form
            onSubmit={(event) => {
              event.preventDefault();
              addMember.mutate();
            }}
            className="space-y-4"
          >
            <div className="space-y-1.5">
              <Label htmlFor="project-member">
                {me.data?.user.isAdmin ? "Username or email" : "Username"}
              </Label>
              <Input
                id="project-member"
                autoFocus
                required
                value={identifier}
                onChange={(event) => setIdentifier(event.target.value)}
                placeholder={
                  me.data?.user.isAdmin ? "ada or ada@example.com" : "ada"
                }
              />
            </div>
            <div className="space-y-1.5">
              <Label htmlFor="project-member-role">Role</Label>
              <Select
                id="project-member-role"
                value={role}
                onChange={(event) => setRole(event.target.value as Role)}
              >
                {ROLES.map((value) => (
                  <option key={value} value={value}>
                    {ROLE_LABELS[value]}
                  </option>
                ))}
              </Select>
            </div>
            <DialogFooter>
              <Button
                type="button"
                variant="ghost"
                onClick={() => setAddOpen(false)}
              >
                Cancel
              </Button>
              <Button
                type="submit"
                variant="primary"
                disabled={addMember.isPending}
              >
                {addMember.isPending ? (
                  <Loader2 className="size-4 animate-spin" />
                ) : (
                  <UserPlus className="size-4" strokeWidth={1.5} />
                )}
                Add member
              </Button>
            </DialogFooter>
          </form>
        </DialogContent>
      </Dialog>
    </div>
  );
}
