import { useQueryClient } from "@tanstack/react-query";
import { Loader2, LockKeyhole, Moon, ShieldCheck, Sun } from "lucide-react";
import { useEffect, useState, type FormEvent } from "react";
import { toast } from "sonner";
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
import { authClient } from "@/lib/auth";
import { useMe } from "@/lib/queries";
import {
  applyTheme as saveThemePreference,
  getTheme,
  THEME_CHANGE_EVENT,
  type Theme,
} from "@/lib/theme";
import { cn } from "@/lib/utils";

export function SettingsPage() {
  const { data } = useMe();
  const queryClient = useQueryClient();
  const [name, setName] = useState("");
  const [username, setUsername] = useState("");
  const [profileError, setProfileError] = useState<string | null>(null);
  const [profilePending, setProfilePending] = useState(false);

  const [passwordOpen, setPasswordOpen] = useState(false);
  const [currentPassword, setCurrentPassword] = useState("");
  const [newPassword, setNewPassword] = useState("");
  const [passwordError, setPasswordError] = useState<string | null>(null);
  const [passwordPending, setPasswordPending] = useState(false);

  const [theme, setThemeState] = useState<Theme>("light");

  useEffect(() => {
    setThemeState(getTheme());
    function onChange(event: Event) {
      setThemeState((event as CustomEvent<Theme>).detail);
    }
    window.addEventListener(THEME_CHANGE_EVENT, onChange);
    return () => window.removeEventListener(THEME_CHANGE_EVENT, onChange);
  }, []);

  useEffect(() => {
    if (!data) return;
    setName(data.user.name);
    setUsername(data.user.username || "");
  }, [data]);

  async function saveProfile(event: FormEvent) {
    event.preventDefault();
    setProfilePending(true);
    setProfileError(null);
    try {
      const result = await authClient.updateUser({
        name: name.trim(),
        username: username.trim(),
      });
      if (result.error) {
        setProfileError(result.error.message || "Could not save profile");
        return;
      }
      await queryClient.invalidateQueries({ queryKey: ["me"] });
      toast.success("Profile updated");
    } catch {
      setProfileError("Could not reach the server. Try again.");
    } finally {
      setProfilePending(false);
    }
  }

  async function changePassword(event: FormEvent) {
    event.preventDefault();
    setPasswordPending(true);
    setPasswordError(null);
    try {
      const result = await authClient.changePassword({
        currentPassword,
        newPassword,
        revokeOtherSessions: true,
      });
      if (result.error) {
        setPasswordError(result.error.message || "Could not change password");
        return;
      }
      setCurrentPassword("");
      setNewPassword("");
      setPasswordOpen(false);
      toast.success("Password updated. Other sessions signed out.");
    } catch {
      setPasswordError("Could not reach the server. Try again.");
    } finally {
      setPasswordPending(false);
    }
  }

  function applyTheme(next: Theme) {
    saveThemePreference(next);
    setThemeState(next);
  }

  return (
    <div className="space-y-6">
      <PageHeader
        title="Account"
        description="Manage your profile, password, and display preferences"
      />

      <div className="grid gap-6 lg:grid-cols-[minmax(0,1.35fr)_minmax(340px,0.85fr)]">
        <Card>
          <CardHeader>
            <CardTitle>Profile</CardTitle>
            <CardDescription>
              How your name and handle appear on commits, issues, and reviews
            </CardDescription>
          </CardHeader>
          <CardContent>
            <form onSubmit={saveProfile} className="space-y-5">
              <div className="grid gap-4 sm:grid-cols-2">
                <div className="space-y-1.5">
                  <Label htmlFor="profile-name">Full name</Label>
                  <Input
                    id="profile-name"
                    value={name}
                    onChange={(event) => setName(event.target.value)}
                    required
                  />
                </div>
                <div className="space-y-1.5">
                  <Label htmlFor="profile-username">Username</Label>
                  <Input
                    id="profile-username"
                    value={username}
                    onChange={(event) => setUsername(event.target.value)}
                    required
                  />
                </div>
              </div>

              <div className="space-y-1.5">
                <Label htmlFor="profile-email">Email address</Label>
                <Input
                  id="profile-email"
                  value={data?.user.email || ""}
                  disabled
                />
              </div>

              {profileError ? (
                <p
                  role="alert"
                  className="rounded-lg border border-red/20 bg-red-soft px-3.5 py-2.5 text-[13px] text-red"
                >
                  {profileError}
                </p>
              ) : null}

              <div className="flex justify-end border-t border-line pt-4">
                <Button
                  type="submit"
                  variant="primary"
                  disabled={profilePending}
                >
                  {profilePending ? (
                    <Loader2 className="size-4 animate-spin" />
                  ) : null}
                  Save profile
                </Button>
              </div>
            </form>
          </CardContent>
        </Card>

        <div className="space-y-6">
          <Card>
            <CardHeader>
              <CardTitle>Security</CardTitle>
              <CardDescription>
                Account permissions and password management
              </CardDescription>
            </CardHeader>
            <CardContent className="space-y-4">
              <div className="flex items-center justify-between gap-3 rounded-xl border border-line bg-canvas/60 px-4 py-3">
                <div className="flex items-center gap-2.5">
                  <ShieldCheck
                    className="size-4 text-muted"
                    strokeWidth={1.5}
                  />
                  <span className="text-sm text-ink">Account role</span>
                </div>
                <Badge tone={data?.user.isAdmin ? "accent" : "outline"}>
                  {data?.user.isAdmin ? "Admin" : "Member"}
                </Badge>
              </div>

              <div className="flex items-center justify-between gap-3 rounded-xl border border-line bg-canvas/60 px-4 py-3">
                <div className="min-w-0">
                  <p className="text-sm font-medium text-ink">Password</p>
                  <p className="text-xs text-muted">
                    Signs out other devices when changed
                  </p>
                </div>
                <Button
                  type="button"
                  variant="secondary"
                  onClick={() => {
                    setPasswordError(null);
                    setPasswordOpen(true);
                  }}
                >
                  <LockKeyhole className="size-4" strokeWidth={1.5} />
                  Change
                </Button>
              </div>

              <p className="text-xs leading-5 text-faint">
                Self-service password reset is not enabled. Contact an
                administrator if you lose access.
              </p>
            </CardContent>
          </Card>

          <Card>
            <CardHeader>
              <CardTitle>Appearance</CardTitle>
              <CardDescription>
                Choose how the interface looks on this device
              </CardDescription>
            </CardHeader>
            <CardContent>
              <div className="grid grid-cols-2 gap-2 rounded-xl border border-line bg-elevated p-1">
                {(
                  [
                    { value: "light", label: "Light", icon: Sun },
                    { value: "dark", label: "Dark", icon: Moon },
                  ] as const
                ).map((option) => (
                  <button
                    key={option.value}
                    type="button"
                    onClick={() => applyTheme(option.value)}
                    className={cn(
                      "flex h-10 items-center justify-center gap-2 rounded-lg text-sm font-medium transition-colors",
                      theme === option.value
                        ? "bg-surface text-ink shadow-card"
                        : "text-muted hover:text-ink"
                    )}
                  >
                    <option.icon className="size-4" strokeWidth={1.5} />
                    {option.label}
                  </button>
                ))}
              </div>
            </CardContent>
          </Card>
        </div>
      </div>

      <Dialog open={passwordOpen} onOpenChange={setPasswordOpen}>
        <DialogContent>
          <DialogHeader>
            <DialogTitle>Change password</DialogTitle>
            <DialogDescription>
              Use at least 10 characters. All other active sessions will be
              signed out.
            </DialogDescription>
          </DialogHeader>
          <form onSubmit={changePassword} className="space-y-4">
            <div className="space-y-1.5">
              <Label htmlFor="current-password">Current password</Label>
              <Input
                id="current-password"
                type="password"
                autoComplete="current-password"
                autoFocus
                value={currentPassword}
                onChange={(event) => setCurrentPassword(event.target.value)}
                required
              />
            </div>
            <div className="space-y-1.5">
              <Label htmlFor="next-password">New password</Label>
              <Input
                id="next-password"
                type="password"
                autoComplete="new-password"
                minLength={10}
                value={newPassword}
                onChange={(event) => setNewPassword(event.target.value)}
                required
              />
            </div>
            {passwordError ? (
              <p
                role="alert"
                className="rounded-lg border border-red/20 bg-red-soft px-3.5 py-2.5 text-[13px] text-red"
              >
                {passwordError}
              </p>
            ) : null}
            <DialogFooter>
              <Button
                type="button"
                variant="ghost"
                onClick={() => setPasswordOpen(false)}
              >
                Cancel
              </Button>
              <Button
                type="submit"
                variant="primary"
                disabled={passwordPending}
              >
                {passwordPending ? (
                  <Loader2 className="size-4 animate-spin" />
                ) : null}
                Update password
              </Button>
            </DialogFooter>
          </form>
        </DialogContent>
      </Dialog>
    </div>
  );
}
