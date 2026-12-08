import { createHash, randomBytes, randomUUID } from "node:crypto";
import type { Profile } from "@/contracts";
import { db } from "@/server/db";
import { errorCode, HttpError } from "@/server/http/errors";
import { rateLimit } from "@/server/http/rate-limit";
import { getEmailSender } from "@/server/notifications/email";
import { getProfile } from "./users";

/**
 * FR-01: an account created by phone has no email, so it gets no email notifications. This
 * adds one, proven by a link. Auth.js's own email sign-in can't do it: while signed in it
 * creates a second account instead of linking. Tokens live hashed in VerificationToken.
 */
export const EMAIL_LINK_TTL_SECONDS = 24 * 3600;
const SENDS_PER_USER_PER_HOUR = 5;

const prefix = (userId: string) => `add-email:${userId}:`;
const sha256 = (s: string) => createHash("sha256").update(s).digest("hex");

export async function requestAddEmail(userId: string, email: string) {
  const user = await db.user.findUniqueOrThrow({ where: { id: userId }, select: { email: true } });
  if (user.email)
    throw new HttpError("conflict", "Your account already has an email", {
      reason: "email_already_set",
    });
  const [limit, taken] = await Promise.all([
    rateLimit(`add-email:${userId}`, SENDS_PER_USER_PER_HOUR, 3600),
    db.user.findUnique({ where: { email }, select: { id: true } }),
  ]);
  // Over the cap, or the address belongs to another account: same response, nothing sent.
  if (!limit.ok || taken) return { sent: true as const };

  const token = randomBytes(32).toString("hex");
  await db.$transaction([
    db.verificationToken.deleteMany({ where: { identifier: { startsWith: prefix(userId) } } }),
    db.verificationToken.create({
      data: {
        identifier: `${prefix(userId)}${email}`,
        token: sha256(token),
        expires: new Date(Date.now() + EMAIL_LINK_TTL_SECONDS * 1000),
      },
    }),
  ]);
  const url = new URL("/account/verify-email", process.env.AUTH_URL);
  url.searchParams.set("email", email);
  url.searchParams.set("token", token);
  if (!process.env.RESEND_API_KEY && process.env.NODE_ENV !== "production")
    // Deliberately console only, never the structured logger: the URL holds the token.
    console.log(`\n[auth] add-email link (dev only): ${url}\n`);
  await getEmailSender().send({
    to: email,
    subject: "Confirm your email for ParkShare",
    text: `Confirm this email for your ParkShare account: ${url}\n\nThe link expires in 24 hours. If you didn't ask for this, ignore this email.`,
    html: `<p>Confirm this email for your ParkShare account:</p><p><a href="${url}">Confirm email</a></p><p>The link expires in 24 hours. If you didn't ask for this, ignore this email.</p>`,
    notificationId: randomUUID(),
    type: "account.add_email",
  });
  return { sent: true as const };
}

/** Single use, and only for the account that asked: the identifier carries the user id. */
export async function confirmAddEmail(
  userId: string,
  email: string,
  token: string,
): Promise<Profile> {
  try {
    await db.$transaction(async (tx) => {
      const { count } = await tx.verificationToken.deleteMany({
        where: {
          identifier: `${prefix(userId)}${email}`,
          token: sha256(token),
          expires: { gt: new Date() },
        },
      });
      if (count === 0)
        throw new HttpError("unprocessable", "This link is invalid or has expired", {
          reason: "link_invalid",
        });
      const { count: updated } = await tx.user.updateMany({
        where: { id: userId, email: null },
        data: { email, emailVerified: new Date() },
      });
      if (updated === 0)
        throw new HttpError("conflict", "Your account already has an email", {
          reason: "email_already_set",
        });
      await tx.auditLog.create({
        data: { actorId: userId, action: "user.email_added", targetType: "User", targetId: userId },
      });
    });
  } catch (e) {
    if (errorCode(e) === "P2002")
      throw new HttpError("conflict", "This email is already used by another account", {
        reason: "email_in_use",
      });
    throw e;
  }
  return getProfile(userId);
}
