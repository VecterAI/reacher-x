/// <reference types="vite/client" />

import { convexTest } from "convex-test";
import { afterEach, describe, expect, test, vi } from "vitest";
import { api } from "./_generated/api";
import schema from "./schema";

const modules = import.meta.glob("./**/*.ts");

const { ResendMock, sendMock } = vi.hoisted(() => {
  const sendMock = vi.fn();
  const ResendMock = vi.fn(function ResendMock() {
    return { emails: { send: sendMock } };
  });
  return { ResendMock, sendMock };
});

vi.mock("resend", () => ({ Resend: ResendMock }));
vi.mock("@react-email/render", () => ({
  render: vi.fn().mockResolvedValue("<html>waitlist</html>"),
}));
vi.mock("../emails/WaitlistConfirmationEmail", () => ({
  WaitlistConfirmationEmail: () => null,
}));

afterEach(() => {
  vi.unstubAllEnvs();
  vi.clearAllMocks();
});

describe("waitlist welcome email", () => {
  test("checks the API key before constructing the Resend client", async () => {
    const t = convexTest(schema, modules);
    vi.stubEnv("RESEND_API_KEY", "");

    await expect(
      t.action(api.sendEmail.sendWelcomeEmail, { email: "avery@example.com" })
    ).rejects.toThrow("RESEND_API_KEY is not set");

    expect(ResendMock).not.toHaveBeenCalled();
    expect(sendMock).not.toHaveBeenCalled();
  });

  test("throws when Resend returns a provider error result", async () => {
    const t = convexTest(schema, modules);
    vi.stubEnv("RESEND_API_KEY", "re_test_key");
    sendMock.mockResolvedValue({
      data: null,
      error: { name: "validation_error", message: "Invalid from address" },
    });

    await expect(
      t.action(api.sendEmail.sendWelcomeEmail, { email: "avery@example.com" })
    ).rejects.toThrow(
      "Resend failed to send waitlist email: Invalid from address"
    );

    expect(ResendMock).toHaveBeenCalledWith("re_test_key");
    expect(sendMock).toHaveBeenCalledTimes(1);
  });

  test("resolves after Resend accepts the email", async () => {
    const t = convexTest(schema, modules);
    vi.stubEnv("RESEND_API_KEY", " re_test_key ");
    sendMock.mockResolvedValue({ data: { id: "email_123" }, error: null });

    await expect(
      t.action(api.sendEmail.sendWelcomeEmail, { email: "avery@example.com" })
    ).resolves.toBeNull();

    expect(ResendMock).toHaveBeenCalledWith("re_test_key");
    expect(sendMock).toHaveBeenCalledWith(
      expect.objectContaining({
        to: "avery@example.com",
        subject: "You're on the wait-list!",
        html: "<html>waitlist</html>",
      })
    );
  });
});
