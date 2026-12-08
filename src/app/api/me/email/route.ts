import { AddEmailBody } from "@/contracts";
import { route } from "@/server/http/route";
import { requestAddEmail } from "@/server/users/email";

// FR-01: adds an email to an account created by phone; 202 once a confirmation link is on its way.
export const POST = route(
  {
    auth: "user",
    body: AddEmailBody,
    rateLimit: { name: "me.email", limit: 10, windowSeconds: 600 },
  },
  async ({ user, body }) =>
    Response.json(await requestAddEmail(user.id, body.email), { status: 202 }),
);
