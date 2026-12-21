import { z } from "zod";
import { Uuid } from "./common";

// FR-01 phone sign-in / verification (decision Q4: behind an SMS-sender interface).

/**
 * Indian mobile, accepted as +91XXXXXXXXXX, 91XXXXXXXXXX, 0XXXXXXXXXX (trunk prefix), or 10
 * digits; spaces, dashes, and parentheses are ignored. Always normalized to +91XXXXXXXXXX.
 */
export const IndianMobile = z
  .string()
  .trim()
  .transform((v) => v.replace(/[\s\-()]/g, ""))
  .transform((v) => {
    const national = /^(?:\+?91|0)?([6-9]\d{9})$/.exec(v)?.[1];
    return national ? `+91${national}` : v;
  })
  .pipe(z.string().regex(/^\+91[6-9]\d{9}$/, "Enter an Indian mobile number, e.g. +919812345678"));

/** POST /api/auth/phone/request. */
export const PhoneOtpRequestBody = z.strictObject({ phone: IndianMobile });
export type PhoneOtpRequestBody = z.infer<typeof PhoneOtpRequestBody>;

/** Always the same shape, whether or not a code was actually sent (no account oracle). */
export const PhoneOtpRequestResponse = z.object({
  sent: z.literal(true),
  expiresInSeconds: z.number().int().positive(),
});
export type PhoneOtpRequestResponse = z.infer<typeof PhoneOtpRequestResponse>;

/** POST /api/auth/phone/verify. `mode` picks sign-in (creating the account if new) or verifying the number on the caller's account. */
export const PhoneOtpVerifyBody = z.strictObject({
  phone: IndianMobile,
  code: z.string().regex(/^\d{6}$/, "Enter the 6-digit code"),
  /**
   * "sign_in" (default): sign in as the number's account, even if this browser holds another
   * session, so a number is never attached to whoever happens to be signed in. "verify": add the
   * number to the signed-in caller's account; 401 when signed out.
   */
  mode: z.enum(["sign_in", "verify"]).default("sign_in"),
  /**
   * Signed out only: the number is saved, unverified, on another account (409
   * `phone_unverified_on_account`). True creates a new account and removes the number there.
   */
  confirmNewAccount: z.boolean().optional(),
});
export type PhoneOtpVerifyBody = z.infer<typeof PhoneOtpVerifyBody>;

export const PhoneOtpVerifyResponse = z.object({
  userId: Uuid,
  /** "signed_in": a new session cookie was set. "verified": the number now belongs to the caller's account. */
  result: z.enum(["signed_in", "verified"]),
  isNewUser: z.boolean(),
});
export type PhoneOtpVerifyResponse = z.infer<typeof PhoneOtpVerifyResponse>;
