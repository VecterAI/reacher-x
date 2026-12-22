"use node";

import { action } from "./lib/functionBuilders";
import { sendWelcomeEmailArgsValidator } from "./validators";
import { Resend } from "resend";
import { WaitlistConfirmationEmail } from "../emails/WaitlistConfirmationEmail";
import { render } from "@react-email/render";
import { getWideEventLogger } from "./lib/wideEventLogger";

export const sendWelcomeEmail = action({
  args: sendWelcomeEmailArgsValidator,
  handler: async (ctx, { email }) => {
    const logEvent = getWideEventLogger(ctx);
    const apiKey = process.env.RESEND_API_KEY?.trim();
    if (!apiKey) {
      throw new Error("RESEND_API_KEY is not set in environment variables");
    }
    const resend = new Resend(apiKey);

    try {
      const recipientDomain = email.split("@")[1] ?? "unknown";
      logEvent?.set({
        email_delivery: {
          provider: "resend",
          recipient_domain: recipientDomain,
          template: "WaitlistConfirmationEmail",
        },
      });

      const html = await render(WaitlistConfirmationEmail());

      const result = await resend.emails.send({
        from: "ReacherX <noreply@transactional.reacherx.com>",
        to: email,
        subject: "You're on the wait-list!",
        html: html,
      });
      if (result.error) {
        throw new Error(
          `Resend failed to send waitlist email: ${
            result.error.message ||
            result.error.name ||
            "Unknown provider error"
          }`
        );
      }
    } catch (error) {
      logEvent?.error(error, {
        email_delivery: {
          provider: "resend",
          template: "WaitlistConfirmationEmail",
        },
      });
      throw error;
    }
  },
});
