import { useMutation, useQueryClient } from "@tanstack/react-query";
import {
  ArrowLeft,
  Loader2,
  Plus,
  Trash2,
  UserPlus,
  Users,
} from "lucide-react";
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
import { useGroup, useGroupMembers, useMe } from "@/lib/queries";
import type { Role } from "@shared/constants";
import { ROLE_LABELS, ROLES } from "@shared/constants";
import { formatRole, roleTone } from "@/lib/utils";

export function GroupMembersPage() {
  const confirm = useConfirm();
  const { groupSlug = "" } = useParams();
  const groupQuery = useGroup(groupSlug);
  const membersQuery = useGroupMembers(groupSlug);
  const me = useMe();
  const queryClient = useQueryClient();
  const [addOpen, setAddOpen] = useState(false);
  const [identifier, setIdentifier] = useState("");
  const [role, setRole] = useState<Role>("reporter");

  const group = groupQuery.data?.group;
  const members = membersQuery.data?.members ?? [];
  const canManage = Boolean(membersQuery.data?.canManage);
  const personal = Boolean(group?.personal);

  async function refresh() {
    await Promise.all([
      queryClient.invalidateQueries({
        queryKey: ["group", groupSlug, "members"],
      }),
      queryClient.invalidateQueries({ queryKey: ["group", groupSlug] }),
      queryClient.invalidateQueries({ queryKey: ["me"] }),
    ]);
  }

  const addMember = useMutation({
    mutationFn: () =>
      api.post(`/groups/${groupSlug}/members`, { identifier, role }),
    onSuccess: async () => {
      toast.success("Member added");
      setAddOpen(false);
      setIdentifier("");
      setRole("reporter");
      await refresh();
    },
    onError: (error) => toast.error(errorMessage(error)),
  });

  const updateRole = useMutation({
    mutationFn: ({ userId, nextRole }: { userId: string; nextRole: Role }) =>
      api.patch(`/groups/${groupSlug}/members/${userId}`, { role: nextRole }),
    onSuccess: async () => {
      toast.success("Role updated");
      await refresh();
    },
    onError: (error) => toast.error(errorMessage(error)),
  });

  const removeMember = useMutation({
    mutationFn: (userId: string) =>
      api.delete(`/groups/${groupSlug}/members/${userId}`),
    onSuccess: async () => {
      toast.success("Member removed");
      await refresh();
    },
    onError: (error) => toast.error(errorMessage(error)),
  });

  if (!groupQuery.isLoading && !group) {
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

  return (
    <div className="space-y-5">
      <PageHeader
        breadcrumb={
          <Link
            to={`/groups/${groupSlug}`}
            className="inline-flex min-h-9 items-center gap-1.5 text-xs font-medium text-muted hover:text-ink"
          >
            <ArrowLeft className="size-3.5" strokeWidth={1.5} />
            {group?.name || groupSlug}
          </Link>
        }
        title="Members"
        meta={`${members.length} total`}
        actions={
          canManage && !personal ? (
            <Button variant="primary" onClick={() => setAddOpen(true)}>
              <Plus className="size-4" strokeWidth={1.5} />
              Add member
            </Button>
          ) : null
        }
      />

      {personal ? (
        <div className="rounded-xl border border-line bg-surface px-5 py-3.5 text-sm text-muted shadow-card">
          This is your personal group — its membership is fixed to your account.
        </div>
      ) : null}

      {membersQuery.isLoading ? (
        <ListSkeleton rows={4} />
      ) : membersQuery.error ? (
        <ErrorState
          title="Could not load members"
          onRetry={() => void membersQuery.refetch()}
        />
      ) : members.length === 0 ? (
        <EmptyState icon={Users} title="No members yet" />
      ) : (
        <div className="overflow-hidden rounded-xl border border-line bg-surface shadow-card">
          <div className="grid grid-cols-[minmax(0,1fr)_150px_72px] gap-3 border-b border-line bg-canvas/50 px-5 py-3 text-xs font-medium text-faint sm:grid-cols-[minmax(0,1fr)_180px_96px]">
            <span>Member</span>
            <span>Role</span>
            <span className="text-right">Actions</span>
          </div>
          <div className="divide-y divide-line">
            {members.map((member) => {
              const isSelf = member.user.id === me.data?.user.id;
              return (
                <div
                  key={member.user.id}
                  className="grid grid-cols-[minmax(0,1fr)_150px_72px] items-center gap-3 px-5 py-3.5 sm:grid-cols-[minmax(0,1fr)_180px_96px]"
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
                        @{member.user.displayUsername || member.user.username}
                        {member.user.email ? ` · ${member.user.email}` : ""}
                      </p>
                    </div>
                  </div>

                  {canManage && !personal ? (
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

                  <div className="flex justify-end">
                    {canManage && !personal && !isSelf ? (
                      <Button
                        variant="ghost"
                        size="icon"
                        aria-label={`Remove ${member.user.name}`}
                        onClick={() => {
                          void confirm({
                            title: `Remove ${member.user.name}?`,
                            description: `${member.user.name} will lose access through this group. Direct project memberships stay.`,
                            confirmLabel: "Remove member",
                            tone: "danger",
                          }).then((accepted) => {
                            if (accepted) removeMember.mutate(member.user.id);
                          });
                        }}
                      >
                        <Trash2 className="size-4" strokeWidth={1.5} />
                      </Button>
                    ) : (
                      <span className="text-xs text-faint">
                        {isSelf ? "You" : "—"}
                      </span>
                    )}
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
            <DialogTitle>Add a member</DialogTitle>
            <DialogDescription>
              {me.data?.user.isAdmin
                ? "Search by exact username or email address of an existing account."
                : "Search by exact username of an existing account."}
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
              <Label htmlFor="member-identifier">
                {me.data?.user.isAdmin ? "Username or email" : "Username"}
              </Label>
              <Input
                id="member-identifier"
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
              <Label htmlFor="member-role">Role</Label>
              <Select
                id="member-role"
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
