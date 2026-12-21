"use client";

import { useState } from "react";
import Link from "next/link";
import type { Profile } from "@/contracts";
import { Button, buttonVariants } from "@/components/ui/button";
import { api, ApiError } from "@/lib/api-client";

const REASONS: Record<string, string> = {
  link_invalid:
    "This link is invalid or has expired, or you're signed in to a different account. Request a new one from your account.",
  email_in_use: "This email is already used by another ParkShare account.",
  email_already_set: "Your account already has an email.",
};

/**
 * Confirms on a button press, not on page load, so mail scanners that prefetch links can't
 * consume the single-use token.
 */
export function ConfirmEmail({ email, token }: { email: string; token: string }) {
  const [state, setState] = useState<"idle" | "busy" | "done">("idle");
  const [error, setError] = useState<string | null>(null);

  async function confirm() {
    setState("busy");
    setError(null);
    try {
      await api<Profile>("/api/me/email/confirm", "POST", { email, token });
      setState("done");
    } catch (e) {
      const reason =
        e instanceof ApiError ? (e.details as { reason?: string } | undefined)?.reason : undefined;
      setError((reason && REASONS[reason]) ?? REASONS.link_invalid);
      setState("idle");
    }
  }

  if (state === "done")
    return (
      <div className="mt-4 space-y-4">
        <p role="status">{email} is now on your account.</p>
        <Link href="/account" className={buttonVariants({ className: "h-11 w-full" })}>
          Back to your account
        </Link>
      </div>
    );

  return (
    <div className="mt-4 space-y-4">
      <p className="text-muted-foreground">
        Add <span className="text-foreground font-medium">{email || "this email"}</span> to your
        ParkShare account?
      </p>
      {error && (
        <p role="alert" className="text-destructive text-sm">
          {error}
        </p>
      )}
      <Button
        type="button"
        className="h-11 w-full"
        disabled={state === "busy" || !email || !token}
        onClick={confirm}
      >
        {state === "busy" ? "Confirming…" : "Confirm email"}
      </Button>
    </div>
  );
}
