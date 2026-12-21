import { PhoneOtpVerifyBody } from "@/contracts";
import { sessionCookie, verifyPhoneOtp } from "@/server/auth/phone-otp";
import { getSmsSender, smsNotConfigured } from "@/server/auth/sms";
import { HttpError } from "@/server/http/errors";
import { clientIp } from "@/server/http/rate-limit";
import { route } from "@/server/http/route";

// FR-01: mode "sign_in" signs in (sets the Auth.js session cookie, replacing any other
// session in this browser); mode "verify" adds the number to the caller's account. Single use.
export const POST = route(
  {
    auth: "public",
    body: PhoneOtpVerifyBody,
    rateLimit: { name: "auth.phone.verify", limit: 20, windowSeconds: 600 },
  },
  async ({ req, user, body }) => {
    if (!getSmsSender()) return smsNotConfigured();
    if (body.mode === "verify" && !user) throw new HttpError("unauthorized", "Sign in required");
    const { session, ...result } = await verifyPhoneOtp(
      body.phone,
      body.code,
      body.mode === "verify" ? user : null,
      clientIp(req.headers),
      body.confirmNewAccount,
    );
    return Response.json(result, {
      headers: session ? { "Set-Cookie": sessionCookie(session.token, session.expires) } : {},
    });
  },
);
