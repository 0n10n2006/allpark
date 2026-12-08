import { afterAll, afterEach, beforeEach, describe, expect, test, vi } from "vitest";
import { Profile } from "@/contracts";
import { noParams, req, seedSession } from "../http/helpers";
import { testDb, truncateAll } from "../setup/db";

vi.mock("@/server/db", async () => ({ db: (await import("../setup/db")).testDb }));

const { setEmailSender } = await import("@/server/notifications/email");
const { POST: addRoute } = await import("@/app/api/me/email/route");
const { POST: confirmRoute } = await import("@/app/api/me/email/confirm/route");

type Sent = { to: string; text: string };
let sent: Sent[] = [];

beforeEach(async () => {
  await truncateAll();
  sent = [];
  setEmailSender({ send: async (m) => void sent.push({ to: m.to, text: m.text }) });
});
afterEach(() => setEmailSender(null));
afterAll(() => testDb.$disconnect());

/** A signed-in account created by phone: no email. */
async function phoneOnly(phone = "+919812345678") {
  const s = await seedSession();
  await testDb.user.update({
    where: { id: s.user.id },
    data: { email: null, phone, phoneVerifiedAt: new Date() },
  });
  return s;
}

const add = (cookie: string, email: string) =>
  addRoute(req("/api/me/email", { method: "POST", cookie, body: { email } }), noParams);
const confirm = (cookie: string, email: string, token: string) =>
  confirmRoute(
    req("/api/me/email/confirm", { method: "POST", cookie, body: { email, token } }),
    noParams,
  );
const linkParams = () => {
  const url = new URL(sent.at(-1)!.text.match(/https?:\/\/\S+/)![0]);
  return { email: url.searchParams.get("email")!, token: url.searchParams.get("token")! };
};

describe("POST /api/me/email + /confirm", () => {
  test("emails a link; confirming it sets a verified email on the account", async () => {
    const me = await phoneOnly();
    const res = await add(me.cookie, " Riya@Example.com ");
    expect(res.status).toBe(202);
    expect(await res.json()).toEqual({ sent: true });
    expect(sent).toHaveLength(1);
    expect(sent[0].to).toBe("riya@example.com");
    const { email, token } = linkParams();
    expect(new URL(sent[0].text.match(/https?:\/\/\S+/)![0]).pathname).toBe(
      "/account/verify-email",
    );

    const ok = await confirm(me.cookie, email, token);
    expect(ok.status).toBe(200);
    expect(Profile.parse(await ok.json()).email).toBe("riya@example.com");
    const u = await testDb.user.findUniqueOrThrow({ where: { id: me.user.id } });
    expect(u.emailVerified).not.toBeNull();
    expect(await testDb.auditLog.count({ where: { action: "user.email_added" } })).toBe(1);
    // Single use.
    expect((await confirm(me.cookie, email, token)).status).toBe(422);
  });

  test("another account can't use the link; a wrong or expired token fails", async () => {
    const me = await phoneOnly();
    await add(me.cookie, "riya@example.com");
    const { email, token } = linkParams();
    const other = await phoneOnly("+917012345678");
    expect((await confirm(other.cookie, email, token)).status).toBe(422);
    expect((await confirm(me.cookie, email, "f".repeat(64))).status).toBe(422);
    await testDb.verificationToken.updateMany({ data: { expires: new Date(Date.now() - 1000) } });
    const expired = await confirm(me.cookie, email, token);
    expect(expired.status).toBe(422);
    expect((await expired.json()).error.details).toEqual({ reason: "link_invalid" });
  });

  test("an address another account already has: same response, nothing sent", async () => {
    const taken = await seedSession();
    const me = await phoneOnly();
    const takenEmail = taken.user.email!;
    const res = await add(me.cookie, takenEmail);
    expect(res.status).toBe(202);
    expect(await res.json()).toEqual({ sent: true });
    expect(sent).toHaveLength(0);
  });

  test("an account that already has an email → 409", async () => {
    const me = await seedSession();
    const res = await add(me.cookie, "new@example.com");
    expect(res.status).toBe(409);
    expect((await res.json()).error.details).toEqual({ reason: "email_already_set" });
  });

  test("address taken between link and confirm → 409 email_in_use", async () => {
    const me = await phoneOnly();
    await add(me.cookie, "riya@example.com");
    const { email, token } = linkParams();
    await testDb.user.create({ data: { email: "riya@example.com" } });
    const res = await confirm(me.cookie, email, token);
    expect(res.status).toBe(409);
    expect((await res.json()).error.details).toEqual({ reason: "email_in_use" });
  });
});
