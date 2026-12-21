import { createHmac, randomBytes, randomInt, timingSafeEqual } from "node:crypto";
import type { PhoneOtpVerifyResponse } from "@/contracts";
import { type CurrentUser, SESSION_COOKIES } from "@/server/auth/guards";
import { db } from "@/server/db";
import { HttpError } from "@/server/http/errors";
import { rateLimit } from "@/server/http/rate-limit";
import type { SmsSender } from "./sms";

/**
 * Phone one-time codes (FR-01). Codes live hashed in Auth.js's VerificationToken table under
 * identifier "phone:<E.164>", so no schema change is needed and email links are unaffected.
 * Sign-in creates an Auth.js database session directly; getCurrentUser reads it like any other.
 */
export const OTP_TTL_SECONDS = 10 * 60;
export const SESSION_MAX_AGE_SECONDS = 30 * 24 * 3600; // Auth.js default
const SEND_PER_PHONE_PER_HOUR = 5;
const SEND_PER_PHONE_PER_DAY = 10;
const SEND_PER_IP_PER_HOUR = 20;
/** Guesses one client may make against one code; past it only that client is refused. */
export const ATTEMPTS_PER_CODE_PER_IP = 5;
/**
 * Guesses everyone together may make against one code before it is burned. With at most
 * SEND_PER_PHONE_PER_DAY codes, a targeted number allows ≤ 100 guesses a day (1 in 10,000).
 */
export const ATTEMPTS_PER_CODE = 10;
// Longer than the code TTL, so a code's counters span at most two fixed windows.
const ATTEMPT_WINDOW_SECONDS = 3600;

const identifier = (phone: string) => `phone:${phone}`;

function hashCode(phone: string, code: string) {
  return createHmac("sha256", process.env.AUTH_SECRET!).update(`${phone}:${code}`).digest("hex");
}

const wrongCode = () =>
  new HttpError("unprocessable", "That code is wrong or has expired", [
    { path: ["code"], message: "Wrong or expired code" },
  ]);

/**
 * Sends a fresh 6-digit code. Over the send caps the SMS is silently skipped so the response
 * never differs (no account or throttling oracle), like email links. Earlier codes are retired
 * only after the SMS went out, so a failed send leaves the code the user already has working.
 */
export async function requestPhoneOtp(phone: string, ip: string, sender: SmsSender) {
  const [byPhone, byPhoneDay, byIp] = await Promise.all([
    rateLimit(`otp:${phone}`, SEND_PER_PHONE_PER_HOUR, 3600),
    rateLimit(`otp.day:${phone}`, SEND_PER_PHONE_PER_DAY, 24 * 3600),
    rateLimit(`otp.ip:${ip}`, SEND_PER_IP_PER_HOUR, 3600),
  ]);
  if (byPhone.ok && byPhoneDay.ok && byIp.ok) {
    const code = String(randomInt(0, 1_000_000)).padStart(6, "0");
    const token = hashCode(phone, code);
    const expires = new Date(Date.now() + OTP_TTL_SECONDS * 1000);
    // Upsert: the same code can come up twice for one number within its TTL.
    await db.verificationToken.upsert({
      where: { identifier_token: { identifier: identifier(phone), token } },
      create: { identifier: identifier(phone), token, expires },
      update: { expires },
    });
    await sender.send(
      phone,
      `${code} is your ParkShare code. It expires in ${OTP_TTL_SECONDS / 60} minutes. Don't share it.`,
    );
    await db.verificationToken.deleteMany({
      where: { identifier: identifier(phone), NOT: { token } },
    });
  }
  return { sent: true as const, expiresInSeconds: OTP_TTL_SECONDS };
}

/**
 * Checks the code without consuming it; returns the stored token to consume. Attempts are
 * counted against the newest live code, so a fresh code always starts with fresh counters.
 * One client past its share is refused (429) without touching the code, so a stranger guessing
 * can't lock the owner out; only many clients together burn the code.
 */
async function checkCode(phone: string, code: string, ip: string) {
  const live = await db.verificationToken.findMany({
    where: { identifier: identifier(phone), expires: { gt: new Date() } },
    orderBy: { createdAt: "desc" },
    select: { token: true },
  });
  if (live.length === 0) throw wrongCode();
  const newest = live[0].token;
  // Counted before comparing, atomically, so concurrent guesses can't overshoot the caps.
  const [byIp, byCode] = await Promise.all([
    rateLimit(`otp.try:${newest}:${ip}`, ATTEMPTS_PER_CODE_PER_IP, ATTEMPT_WINDOW_SECONDS),
    rateLimit(`otp.try:${newest}`, ATTEMPTS_PER_CODE, ATTEMPT_WINDOW_SECONDS),
  ]);
  if (!byCode.ok) {
    await db.verificationToken.deleteMany({ where: { identifier: identifier(phone) } });
    throw new HttpError("rate_limited", "Too many attempts. Request a new code.");
  }
  if (!byIp.ok) throw new HttpError("rate_limited", "Too many attempts. Request a new code.");
  const expected = Buffer.from(hashCode(phone, code), "hex");
  const match = live.find(
    (t) =>
      t.token.length === expected.length * 2 &&
      timingSafeEqual(Buffer.from(t.token, "hex"), expected),
  );
  if (!match) throw wrongCode();
  return match.token;
}

export type VerifyOutcome = PhoneOtpVerifyResponse & {
  session?: { token: string; expires: Date };
};

/**
 * Verifies the code. With `current` (mode "verify"): the number is attached to that account
 * (unless another account has already verified it). Without (mode "sign_in"): signs in to the
 * account that verified this number, or creates one. A number someone merely typed into their profile unverified is never a login
 * key. Signed out, that case is a 409 (`phone_unverified_on_account`) until the caller confirms a
 * new account, since it may be their own email account; the code stays valid for the retry.
 * Numbers on suspended accounts are refused, so a suspension can't be shed by phone sign-in.
 */
export async function verifyPhoneOtp(
  phone: string,
  code: string,
  current: CurrentUser | null,
  ip: string,
  confirmNewAccount = false,
): Promise<VerifyOutcome> {
  const token = await checkCode(phone, code, ip);
  const now = new Date();

  // Any HttpError below rolls back the transaction, including the code's consumption.
  return db.$transaction(async (tx) => {
    // deleteMany's count makes concurrent submits of one code resolve to a single winner.
    const { count } = await tx.verificationToken.deleteMany({
      where: { identifier: identifier(phone), token },
    });
    if (count === 0) throw wrongCode();

    const holder = await tx.user.findUnique({
      where: { phone },
      select: { id: true, phoneVerifiedAt: true, suspendedAt: true },
    });
    if (holder && holder.id !== current?.id && holder.suspendedAt)
      throw new HttpError("forbidden", "This number belongs to a suspended account", {
        reason: "account_suspended",
      });
    const verifiedHolder = holder?.phoneVerifiedAt ? holder : null;
    const unverifiedOther = holder && !holder.phoneVerifiedAt && holder.id !== current?.id;

    if (current) {
      if (verifiedHolder && verifiedHolder.id !== current.id)
        throw new HttpError("conflict", "This number is verified on another account", {
          reason: "phone_in_use",
        });
    } else if (unverifiedOther && !confirmNewAccount) {
      throw new HttpError("conflict", "This number is saved, unverified, on another account", {
        reason: "phone_unverified_on_account",
      });
    }

    const actorId = current?.id ?? null;
    if (unverifiedOther) {
      // The caller proved the number; the other account only typed it in.
      await tx.user.update({ where: { id: holder.id }, data: { phone: null } });
      await tx.auditLog.create({
        data: { actorId, action: "user.phone_released", targetType: "User", targetId: holder.id },
      });
    }

    if (current) {
      await tx.user.update({
        where: { id: current.id },
        data: { phone, phoneVerifiedAt: verifiedHolder?.phoneVerifiedAt ?? now },
      });
      await tx.auditLog.create({
        data: { actorId, action: "user.phone_verified", targetType: "User", targetId: current.id },
      });
      return { userId: current.id, result: "verified" as const, isNewUser: false };
    }

    const user =
      verifiedHolder ??
      (await tx.user.create({ data: { phone, phoneVerifiedAt: now }, select: { id: true } }));
    const session = {
      token: randomBytes(32).toString("hex"),
      expires: new Date(now.getTime() + SESSION_MAX_AGE_SECONDS * 1000),
    };
    await tx.session.create({
      data: { sessionToken: session.token, userId: user.id, expires: session.expires },
    });
    return {
      userId: user.id,
      result: "signed_in" as const,
      isNewUser: verifiedHolder === null,
      session,
    };
  });
}

/** Auth.js's cookie name and flags, so sign-out and getCurrentUser treat it like an email session. */
export function sessionCookie(token: string, expires: Date) {
  const secure = new URL(process.env.AUTH_URL!).protocol === "https:";
  const [secureName, plainName] = SESSION_COOKIES;
  const name = secure ? secureName : plainName;
  return [
    `${name}=${token}`,
    "Path=/",
    `Expires=${expires.toUTCString()}`,
    "HttpOnly",
    "SameSite=Lax",
    ...(secure ? ["Secure"] : []),
  ].join("; ");
}
