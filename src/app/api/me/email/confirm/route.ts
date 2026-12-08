import { ConfirmEmailBody } from "@/contracts";
import { route } from "@/server/http/route";
import { confirmAddEmail } from "@/server/users/email";

// Confirms the emailed link for the signed-in account; returns the updated profile.
export const POST = route(
  {
    auth: "user",
    body: ConfirmEmailBody,
    rateLimit: { name: "me.email.confirm", limit: 20, windowSeconds: 600 },
  },
  async ({ user, body }) => Response.json(await confirmAddEmail(user.id, body.email, body.token)),
);
