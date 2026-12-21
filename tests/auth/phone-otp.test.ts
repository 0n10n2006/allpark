import { afterAll, afterEach, beforeEach, describe, expect, test, vi } from "vitest";
import { PhoneOtpRequestResponse, PhoneOtpVerifyResponse } from "@/contracts";
import { noParams, req, seedSession } from "../http/helpers";
import { testDb, truncateAll } from "../setup/db";

vi.mock("@/server/db", async () => ({ db: (await import("../setup/db")).testDb }));

const { setSmsSenderForTests } = await import("@/server/auth/sms");
const { getCurrentUser } = await import("@/server/auth/guards");
const { POST: requestRoute } = await import("@/app/api/auth/phone/request/route");
const { POST: verifyRoute } = await import("@/app/api/auth/phone/verify/route");

const PHONE = "+919812345678";
let sent: { to: string; text: string }[] = [];

beforeEach(async () => {
  await truncateAll();
  sent = [];
  setSmsSenderForTests({ send: async (to, text) => void sent.push({ to, text }) });
});
afterEach(() => setSmsSenderForTests(undefined));
afterAll(() => testDb.$disconnect());

const lastCode = () => sent.at(-1)!.text.match(/^(\d{6}) /)![1];

const requestCode = (phone = PHONE, ip = "203.0.113.7") =>
  requestRoute(
    req("/api/auth/phone/request", {
      method: "POST",
      body: { phone },
      headers: { "x-real-ip": ip },
    }),
    noParams,
  );
const verify = (
  code: string,
  o: {
    cookie?: string;
    ip?: string;
    phone?: string;
    confirmNewAccount?: boolean;
    mode?: "sign_in" | "verify";
  } = {},
) =>
  verifyRoute(
    req("/api/auth/phone/verify", {
      method: "POST",
      body: {
        phone: o.phone ?? PHONE,
        code,
        // Signed-in calls in this file mean "verify my number" unless a test says otherwise.
        ...((o.mode ?? (o.cookie ? "verify" : undefined)) && {
          mode: o.mode ?? "verify",
        }),
        ...(o.confirmNewAccount !== undefined && { confirmNewAccount: o.confirmNewAccount }),
      },
      cookie: o.cookie,
      headers: { "x-real-ip": o.ip ?? "203.0.113.7" },
    }),
    noParams,
  );
const wrongOf = (code: string) => (code === "000000" ? "000001" : "000000");
const cookieFrom = (res: Response) => res.headers.get("set-cookie")!.split(";")[0];

describe("POST /api/auth/phone/request", () => {
  test("normalises the number, texts a 6-digit code, and stores only a hash", async () => {
    const res = await requestCode("98123 45678");
    expect(res.status).toBe(200);
    expect(PhoneOtpRequestResponse.parse(await res.json())).toEqual({
      sent: true,
      expiresInSeconds: 600,
    });
    expect(sent).toHaveLength(1);
    expect(sent[0].to).toBe(PHONE);
    const code = lastCode();
    const rows = await testDb.verificationToken.findMany();
    expect(rows).toHaveLength(1);
    expect(rows[0].identifier).toBe(`phone:${PHONE}`);
    expect(rows[0].token).not.toContain(code);
  });

  test("a new request replaces the old code", async () => {
    await requestCode();
    const first = lastCode();
    await requestCode();
    expect(await testDb.verificationToken.count()).toBe(1);
    if (first !== lastCode()) expect((await verify(first)).status).toBe(422);
  });

  test("rejects non-Indian numbers with 400", async () => {
    expect((await requestCode("+14155550123")).status).toBe(400);
    expect((await requestCode("12345")).status).toBe(400);
    expect(sent).toHaveLength(0);
  });

  test("over the per-number cap the response is identical but nothing is sent", async () => {
    for (let i = 0; i < 5; i++) await requestCode(PHONE, `198.51.100.${i}`);
    expect(sent).toHaveLength(5);
    const res = await requestCode(PHONE, "198.51.100.99");
    expect(res.status).toBe(200);
    expect(await res.json()).toEqual({ sent: true, expiresInSeconds: 600 });
    expect(sent).toHaveLength(5);
  });

  test("503 when no SMS provider is configured (production default)", async () => {
    setSmsSenderForTests(null);
    const res = await requestCode();
    expect(res.status).toBe(503);
    expect((await res.json()).error.code).toBe("sms_not_configured");
  });
});

describe("POST /api/auth/phone/verify (signed out)", () => {
  test("new number: creates a verified account and sets a working session cookie", async () => {
    await requestCode();
    const res = await verify(lastCode());
    expect(res.status).toBe(200);
    const body = PhoneOtpVerifyResponse.parse(await res.json());
    expect(body).toMatchObject({ result: "signed_in", isNewUser: true });
    const setCookie = res.headers.get("set-cookie")!;
    expect(setCookie).toMatch(
      /^authjs\.session-token=[0-9a-f]{64}; Path=\/; Expires=.+; HttpOnly; SameSite=Lax$/,
    );
    const me = await getCurrentUser(req("/", { cookie: cookieFrom(res) }));
    expect(me?.id).toBe(body.userId);
    const user = await testDb.user.findUniqueOrThrow({ where: { id: body.userId } });
    expect(user.phone).toBe(PHONE);
    expect(user.phoneVerifiedAt).not.toBeNull();
  });

  test("codes are single use", async () => {
    await requestCode();
    const code = lastCode();
    expect((await verify(code)).status).toBe(200);
    expect((await verify(code)).status).toBe(422);
  });

  test("returning number signs in to the same account", async () => {
    await requestCode();
    const first = PhoneOtpVerifyResponse.parse(await (await verify(lastCode())).json());
    await requestCode();
    const again = PhoneOtpVerifyResponse.parse(await (await verify(lastCode())).json());
    expect(again).toEqual({ userId: first.userId, result: "signed_in", isNewUser: false });
    expect(await testDb.user.count()).toBe(1);
  });

  test("wrong and expired codes → 422 with no session", async () => {
    await requestCode();
    const code = lastCode();
    const wrong = code === "000000" ? "000001" : "000000";
    const res = await verify(wrong);
    expect(res.status).toBe(422);
    expect(res.headers.get("set-cookie")).toBeNull();
    await testDb.verificationToken.updateMany({ data: { expires: new Date(Date.now() - 1000) } });
    expect((await verify(code)).status).toBe(422);
    expect(await testDb.session.count()).toBe(0);
  });

  test("one client's wrong guesses lock out only that client, not the number's owner", async () => {
    await requestCode();
    const code = lastCode();
    for (let i = 0; i < 5; i++)
      expect((await verify(wrongOf(code), { ip: "198.51.100.66" })).status).toBe(422);
    expect((await verify(code, { ip: "198.51.100.66" })).status).toBe(429);
    expect((await verify(code)).status).toBe(200);
  });

  test("many clients together burn the code after the per-code cap", async () => {
    await requestCode();
    const code = lastCode();
    for (let i = 0; i < 10; i++)
      expect((await verify(wrongOf(code), { ip: `198.51.100.${i % 2}` })).status).toBe(422);
    expect((await verify(code, { ip: "192.0.2.1" })).status).toBe(429);
    expect(await testDb.verificationToken.count()).toBe(0);
  });

  test("at most 10 codes a day per number, even from many clients", async () => {
    for (let i = 0; i < 12; i++) {
      const res = await requestCode(PHONE, `198.51.100.${i}`);
      expect(res.status).toBe(200);
      // Stay under the hourly cap by moving that counter's window: the daily one keeps counting.
      await testDb.rateLimit.deleteMany({ where: { key: `otp:${PHONE}` } });
    }
    expect(sent).toHaveLength(10);
  });

  test("a fresh code starts with fresh counters", async () => {
    await requestCode();
    const first = lastCode();
    for (let i = 0; i < 5; i++) await verify(wrongOf(first));
    expect((await verify(first)).status).toBe(429);
    await requestCode();
    expect((await verify(lastCode())).status).toBe(200);
  });

  test("a failed SMS send leaves the previous code working", async () => {
    await requestCode();
    const code = lastCode();
    setSmsSenderForTests({
      send: async () => {
        throw new Error("provider down");
      },
    });
    expect((await requestCode()).status).toBe(500);
    setSmsSenderForTests({ send: async (to, text) => void sent.push({ to, text }) });
    expect((await verify(code)).status).toBe(200);
  });

  test("accepts the 0-prefixed national form", async () => {
    await requestCode("098123-45678");
    expect(sent[0].to).toBe(PHONE);
    expect((await verify(lastCode(), { phone: "09812345678" })).status).toBe(200);
  });

  test("a number on a suspended account is refused, and no new account is made", async () => {
    for (const verified of [true, false]) {
      await truncateAll();
      const s = await seedSession();
      await testDb.user.update({
        where: { id: s.user.id },
        data: {
          phone: PHONE,
          phoneVerifiedAt: verified ? new Date() : null,
          suspendedAt: new Date(),
        },
      });
      await requestCode();
      const res = await verify(lastCode(), { confirmNewAccount: true });
      expect(res.status).toBe(403);
      expect((await res.json()).error.details).toEqual({ reason: "account_suspended" });
      expect(await testDb.user.count()).toBe(1);
      expect(await testDb.session.count()).toBe(1); // only the seeded one
      expect((await testDb.user.findUniqueOrThrow({ where: { id: s.user.id } })).phone).toBe(PHONE);
    }
  });

  test("number saved unverified on another account: 409 first, new account only when confirmed", async () => {
    const other = await seedSession();
    await testDb.user.update({ where: { id: other.user.id }, data: { phone: PHONE } });
    await requestCode();
    const code = lastCode();

    const first = await verify(code);
    expect(first.status).toBe(409);
    expect((await first.json()).error.details).toEqual({ reason: "phone_unverified_on_account" });
    expect(first.headers.get("set-cookie")).toBeNull();
    // Nothing changed, and the code is still usable for the confirmed retry.
    expect((await testDb.user.findUniqueOrThrow({ where: { id: other.user.id } })).phone).toBe(
      PHONE,
    );
    expect(await testDb.verificationToken.count()).toBe(1);

    const body = PhoneOtpVerifyResponse.parse(
      await (await verify(code, { confirmNewAccount: true })).json(),
    );
    expect(body).toMatchObject({ result: "signed_in", isNewUser: true });
    expect(body.userId).not.toBe(other.user.id);
    expect(
      (await testDb.user.findUniqueOrThrow({ where: { id: other.user.id } })).phone,
    ).toBeNull();
    expect(await testDb.auditLog.count({ where: { action: "user.phone_released" } })).toBe(1);
  });
});

describe("POST /api/auth/phone/verify (signed in)", () => {
  test("sign-in mode on a browser signed in as someone else never touches that account", async () => {
    const someoneElse = await seedSession();
    await requestCode();
    const res = await verify(lastCode(), { cookie: someoneElse.cookie, mode: "sign_in" });
    expect(res.status).toBe(200);
    const body = PhoneOtpVerifyResponse.parse(await res.json());
    expect(body).toMatchObject({ result: "signed_in", isNewUser: true });
    expect(body.userId).not.toBe(someoneElse.user.id);
    const other = await testDb.user.findUniqueOrThrow({ where: { id: someoneElse.user.id } });
    expect(other.phone).toBeNull();
    expect(other.phoneVerifiedAt).toBeNull();
    // The browser now holds the phone account's session.
    expect((await getCurrentUser(req("/", { cookie: cookieFrom(res) })))?.id).toBe(body.userId);
  });

  test("verify mode requires a session (401), and leaves the code usable", async () => {
    await requestCode();
    const code = lastCode();
    const res = await verify(code, { mode: "verify" });
    expect(res.status).toBe(401);
    expect(await testDb.verificationToken.count()).toBe(1);
  });

  test("verifies the number on the caller's account without a new session", async () => {
    const me = await seedSession();
    await testDb.user.update({ where: { id: me.user.id }, data: { phone: PHONE } });
    await requestCode();
    const res = await verify(lastCode(), { cookie: me.cookie });
    expect(res.status).toBe(200);
    expect(res.headers.get("set-cookie")).toBeNull();
    expect(await res.json()).toEqual({ userId: me.user.id, result: "verified", isNewUser: false });
    const u = await testDb.user.findUniqueOrThrow({ where: { id: me.user.id } });
    expect(u.phoneVerifiedAt).not.toBeNull();
    expect(await testDb.auditLog.count({ where: { action: "user.phone_verified" } })).toBe(1);
  });

  test("409 when another account already verified the number", async () => {
    const owner = await seedSession();
    await testDb.user.update({
      where: { id: owner.user.id },
      data: { phone: PHONE, phoneVerifiedAt: new Date() },
    });
    const me = await seedSession();
    await requestCode();
    const res = await verify(lastCode(), { cookie: me.cookie });
    expect(res.status).toBe(409);
    expect((await res.json()).error.details).toEqual({ reason: "phone_in_use" });
  });

  test("takes over an unverified claim from another account", async () => {
    const squatter = await seedSession();
    await testDb.user.update({ where: { id: squatter.user.id }, data: { phone: PHONE } });
    const me = await seedSession();
    await requestCode();
    expect((await verify(lastCode(), { cookie: me.cookie })).status).toBe(200);
    expect((await testDb.user.findUniqueOrThrow({ where: { id: me.user.id } })).phone).toBe(PHONE);
    expect(
      (await testDb.user.findUniqueOrThrow({ where: { id: squatter.user.id } })).phone,
    ).toBeNull();
  });
});
