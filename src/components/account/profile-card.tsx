"use client";

import { useState } from "react";
import { useForm } from "react-hook-form";
import { zodResolver } from "@hookform/resolvers/zod";
import type { z } from "zod";
import { toast } from "sonner";
import { type AddEmailResponse, type Profile, UpdateProfileBody } from "@/contracts";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { PhoneOtpForm } from "@/components/auth/phone-otp-form";
import { api, ApiError } from "@/lib/api-client";
import { applyServerErrors, Field, Section } from "./field";

/** setValueAs also sees the (possibly null) default value, not just typed strings. */
const blankTo =
  <T,>(empty: T) =>
  (v: unknown) =>
    typeof v === "string" && v.trim() !== "" ? v.trim() : empty;

/** Accounts created by phone have no email: add one, proven by a link (POST /api/me/email). */
function AddEmail() {
  const [email, setEmail] = useState("");
  const [busy, setBusy] = useState(false);
  const [sentTo, setSentTo] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);

  async function send(e: React.FormEvent) {
    e.preventDefault();
    setBusy(true);
    setError(null);
    try {
      await api<AddEmailResponse>("/api/me/email", "POST", { email });
      setSentTo(email.trim());
    } catch (err) {
      setError(
        err instanceof ApiError
          ? (err.issues[0]?.message ?? err.message)
          : "Couldn't send the link. Try again.",
      );
    } finally {
      setBusy(false);
    }
  }

  if (sentTo)
    return (
      <p role="status" className="text-sm">
        We sent a confirmation link to {sentTo}. Open it while signed in to finish. It expires in 24
        hours.
      </p>
    );
  return (
    <form onSubmit={send} className="space-y-2" noValidate>
      <Field
        id="profile-add-email"
        label="Email"
        hint="Add an email to get booking confirmations, receipts and reminders by email, and to sign in with an email link."
        error={error ? { type: "server", message: error } : undefined}
      >
        {(p) => (
          <Input
            {...p}
            type="email"
            autoComplete="email"
            value={email}
            onChange={(e) => setEmail(e.target.value)}
            className="h-11"
          />
        )}
      </Field>
      <Button type="submit" variant="outline" className="h-11" disabled={busy || !email.trim()}>
        {busy ? "Sending…" : "Send confirmation link"}
      </Button>
    </form>
  );
}

export function ProfileCard({
  profile,
  onSaved,
  phoneVerificationAvailable,
}: {
  profile: Profile;
  onSaved: (p: Profile) => void;
  phoneVerificationAvailable: boolean;
}) {
  const [phone, setPhone] = useState(profile.phone);
  const [verifying, setVerifying] = useState(false);
  const form = useForm<
    z.input<typeof UpdateProfileBody>,
    unknown,
    z.output<typeof UpdateProfileBody>
  >({
    resolver: zodResolver(UpdateProfileBody),
    defaultValues: { name: profile.name ?? undefined, phone: profile.phone },
  });
  const { errors, isSubmitting } = form.formState;

  async function onSubmit(body: UpdateProfileBody) {
    try {
      const saved = await api<Profile>("/api/me/profile", { method: "PATCH", body });
      setPhone(saved.phone);
      setVerifying(false);
      onSaved(saved);
      toast.success("Profile saved");
    } catch (e) {
      if (!applyServerErrors(e, ["name", "phone"], form.setError, "phone"))
        toast.error("Couldn't save your profile. Try again.");
    }
  }

  return (
    <Section title="Profile">
      <form onSubmit={form.handleSubmit(onSubmit)} className="space-y-4" noValidate>
        <Field id="profile-name" label="Name" error={errors.name}>
          {(p) => (
            <Input
              {...p}
              {...form.register("name", { setValueAs: blankTo(undefined) })}
              autoComplete="name"
              className="h-11"
            />
          )}
        </Field>
        {profile.email && (
          <Field id="profile-email" label="Email" hint="Your sign-in email can't be changed here.">
            {(p) => <Input {...p} value={profile.email ?? ""} readOnly className="bg-muted h-11" />}
          </Field>
        )}
        <Field
          id="profile-phone"
          label="Mobile number"
          hint="Indian mobile with +91, e.g. +919812345678"
          error={errors.phone}
        >
          {(p) => (
            <Input
              {...p}
              {...form.register("phone", { setValueAs: blankTo(null) })}
              type="tel"
              inputMode="tel"
              autoComplete="tel"
              placeholder="+91"
              className="h-11"
            />
          )}
        </Field>
        {phone && profile.phoneVerified && (
          <p className="text-sm text-green-700 dark:text-green-400" role="note">
            Number verified.
          </p>
        )}
        {phone && !profile.phoneVerified && !phoneVerificationAvailable && (
          <p className="text-muted-foreground text-sm" role="note">
            Not verified yet. Phone verification is coming soon.
          </p>
        )}
        {phone && !profile.phoneVerified && phoneVerificationAvailable && !verifying && (
          <div className="flex flex-wrap items-center gap-3" role="note">
            <p className="text-sm text-amber-700 dark:text-amber-400">
              Not verified yet. Confirm this number with a one-time code.
            </p>
            <Button
              type="button"
              variant="outline"
              className="h-11"
              onClick={() => setVerifying(true)}
            >
              Verify number
            </Button>
          </div>
        )}
        <Button type="submit" className="h-11" disabled={isSubmitting}>
          {isSubmitting ? "Saving…" : "Save profile"}
        </Button>
      </form>
      {!profile.email && (
        <div className="mt-4 border-t pt-4">
          <AddEmail />
        </div>
      )}
      {phone && !profile.phoneVerified && verifying && (
        <div className="mt-4 border-t pt-4">
          <PhoneOtpForm
            initialPhone={phone}
            lockPhone
            signedIn
            submitLabel="Text me a code"
            onVerified={() => {
              setVerifying(false);
              onSaved({ ...profile, phone, phoneVerified: true });
              toast.success("Number verified");
            }}
          />
        </div>
      )}
    </Section>
  );
}
