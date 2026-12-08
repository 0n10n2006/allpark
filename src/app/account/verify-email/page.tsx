import type { Metadata } from "next";
import { Suspense } from "react";
import { ConfirmEmail } from "@/components/account/confirm-email";

export const metadata: Metadata = { title: "Confirm your email" };

// The link from POST /api/me/email lands here. src/proxy.ts sends signed-out visitors to
// sign-in first; the confirm call itself enforces that the link belongs to this account.
export default function VerifyEmailPage(props: PageProps<"/account/verify-email">) {
  return (
    <section className="mx-auto max-w-sm" aria-labelledby="verify-email-title">
      <h1 id="verify-email-title" className="text-3xl font-bold">
        Confirm your email
      </h1>
      <Suspense>
        <VerifyEmailContent {...props} />
      </Suspense>
    </section>
  );
}

async function VerifyEmailContent({ searchParams }: PageProps<"/account/verify-email">) {
  const params = await searchParams;
  const email = typeof params.email === "string" ? params.email : "";
  const token = typeof params.token === "string" ? params.token : "";
  return <ConfirmEmail email={email} token={token} />;
}
