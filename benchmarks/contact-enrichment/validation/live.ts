import { resolveMx as dnsResolveMx } from "node:dns/promises";
import { z } from "zod";
import type { Transport } from "../../core/calls/http";
import {
  sendTreg,
  tregOutput,
  type TregCall,
} from "../../people-search/tools/treg/treg";
import { millionVerifierVerdict, type EmailVerdict } from "./email";
import type { Verifiers } from "./grade";
import { libPhoneNumberParser, lineVerdict, type PhoneVerdict } from "./phone";

/**
 * The live verifiers of #171, neutral and never contenders: DNS for MX
 * records, MillionVerifier for inboxes, TrestleIQ for line type and
 * validity, and HLR Lookup for whether a mobile is live, all but DNS through
 * Treg.
 *
 * A carrier lookup shows that a line is active, not who owns it: a verified
 * number may belong to someone else. That is disclosed with the results, and
 * only the ground-truth anchors measure ownership.
 *
 * A check that fails (a non-2xx answer, an unreadable body, a timeout, or a
 * verifier reporting its own error) is tried once more only after an
 * unbilled failure, then throws VerifierFailure: a failed check is never
 * turned into a verdict. When every attempt failed unbilled and nothing
 * billed came before, it throws VerifierUnsent, so the check can run again
 * later. Messages never carry the email or number checked.
 */

export type LiveVerifierDeps = Readonly<{
  transport: Transport;
  secrets: Readonly<Record<string, string>>;
  resolveMx?: (domain: string) => Promise<readonly unknown[]>;
}>;

export class VerifierFailure extends Error {}

/**
 * Every attempt failed unbilled (a non-2xx answer from Treg, an HLR error
 * result) and nothing billed came before: like a request refused unsent,
 * the check is not a result and runs again next time.
 */
export class VerifierUnsent extends VerifierFailure {
  constructor(
    message: string,
    // The last attempt's HTTP status; null for an error inside a 2xx answer.
    readonly httpStatus: number | null
  ) {
    super(message);
  }
}

// DNS answers that mean the domain has no MX records, not that DNS failed.
const NO_RECORDS = new Set(["ENOTFOUND", "ENODATA"]);
// Mobile live statuses from HLR Lookup. An absent subscriber is assigned
// with the handset off, so the line is live.
const HLR_LIVE: Readonly<Record<string, boolean>> = {
  LIVE: true,
  ABSENT_SUBSCRIBER: true,
  DEAD: false,
};
const FIXED_LINES = new Set(["landline", "fixedvoip", "nonfixedvoip"]);
const SERVICE_LINES = new Set(["tollfree", "premium", "voicemail"]);

const loose = z.record(z.string(), z.unknown());
const asRecord = (value: unknown) => loose.catch({}).parse(value);

// `free` marks a failure the provider does not bill (a non-2xx answer from
// Treg, an HLR per-result error); only those are tried again. A timeout or a
// network failure may already have been answered and billed, and a 2xx
// answer from TrestleIQ is always billed, so neither is repeated.
type Attempt<T> =
  | { ok: true; value: T }
  | { ok: false; reason: string; free: boolean; httpStatus?: number };

/**
 * Runs a check, once more only after an unbilled failure, then gives up:
 * VerifierUnsent when every attempt was unbilled, else VerifierFailure.
 */
async function twice<T>(
  what: string,
  check: (attempt: number) => Promise<Attempt<T>>
): Promise<T> {
  let failed: Readonly<{ reason: string; free: boolean; httpStatus?: number }> =
    { reason: "", free: false };
  for (const attempt of [1, 2]) {
    const result = await check(attempt);
    if (result.ok) return result.value;
    failed = result;
    if (!result.free) break;
  }
  const message = `${what} failed (${failed.reason}).`;
  throw failed.free
    ? new VerifierUnsent(message, failed.httpStatus ?? null)
    : new VerifierFailure(message);
}

/** One Treg call: its body as an object, or why the call failed. */
async function tregBody(
  deps: LiveVerifierDeps,
  call: TregCall
): Promise<Attempt<Record<string, unknown>>> {
  if (!deps.secrets.TREG_TOKEN) throw new Error("TREG_TOKEN is not set.");
  try {
    const { exchange } = await sendTreg(deps, call);
    const { status, body } = exchange.response;
    if (status < 200 || status >= 300)
      return {
        ok: false,
        reason: `HTTP ${status}`,
        free: true,
        httpStatus: status,
      };
    const parsed = loose.safeParse(body);
    if (!parsed.success)
      return { ok: false, reason: "unreadable body", free: false };
    return { ok: true, value: tregOutput(parsed.data) };
  } catch (error) {
    // fetch's timeout, abort and network failures; anything else propagates.
    if (
      error instanceof TypeError ||
      (error instanceof Error &&
        (error.name === "AbortError" || error.name === "TimeoutError"))
    )
      return { ok: false, reason: error.name, free: false };
    throw error;
  }
}

const text = (raw: unknown) =>
  typeof raw === "string" && raw.trim() ? raw.trim() : null;

export function liveVerifiers(deps: LiveVerifierDeps): Verifiers {
  const resolve = deps.resolveMx ?? dnsResolveMx;

  const hasMx = async (domain: string) => {
    let records: readonly unknown[];
    try {
      records = await resolve(domain);
    } catch (error) {
      const code =
        typeof error === "object" && error !== null && "code" in error
          ? error.code
          : null;
      if (typeof code === "string" && NO_RECORDS.has(code)) return false;
      throw new VerifierFailure(
        `The MX lookup failed (${typeof code === "string" ? code : "unknown error"}).`
      );
    }
    // A null MX (RFC 7505: one record pointing at ".") refuses all mail.
    return records.some((record) => {
      const exchange = asRecord(record).exchange;
      return !(
        typeof exchange === "string" &&
        (exchange === "" || exchange === ".")
      );
    });
  };

  const verifyEmail = (email: string) =>
    twice<EmailVerdict>("MillionVerifier", async (attempt) => {
      const answer = await tregBody(deps, {
        step: `millionverifier#${attempt}`,
        endpoint: "millionverifier.people.email.verify",
        method: "GET",
        query: { email, timeout: "20" },
      });
      if (!answer.ok) return answer;
      const result = text(answer.value.result);
      if (text(answer.value.error))
        return { ok: false, reason: "verifier error", free: false };
      if (!result) return { ok: false, reason: "no result", free: false };
      if (result === "error")
        return { ok: false, reason: "error result", free: false };
      return { ok: true, value: millionVerifierVerdict(result) };
    });

  /** HLR Lookup's live status for a mobile: true, false or unknown. */
  const mobileLive = (e164: string) =>
    twice<boolean | null>("HLR Lookup", async (attempt) => {
      const answer = await tregBody(deps, {
        step: `hlrlookup#${attempt}`,
        endpoint: "hlrlookup.people.phone.verify",
        body: {
          telephone_number: e164.replace(/^\+/, ""),
          save_to_cache: "PRIVATE",
          cache_days_global: 0,
          cache_days_private: 0,
          // Without it a +1 number answers NOT_AVAILABLE_NETWORK_ONLY.
          ...(e164.startsWith("+1") ? { usa_status: "YES" } : {}),
        },
      });
      if (!answer.ok) return answer;
      const results = answer.value.results;
      if (!Array.isArray(results) || !results.length)
        return { ok: false, reason: "no result", free: false };
      const parsedFirst = loose.safeParse(results[0]);
      if (!parsedFirst.success)
        return { ok: false, reason: "unreadable result", free: false };
      const first = parsedFirst.data;
      // INSUFFICIENT_CREDIT, TOO_MANY_REQUESTS, INTERNAL_ERROR and the like:
      // no verdict, and not billed.
      const error = text(first.error);
      if (error !== null && error !== "NONE")
        return { ok: false, reason: "lookup error", free: true };
      const status = text(first.live_status);
      // A result with neither an error nor a status established nothing.
      if (status === null)
        return { ok: false, reason: "no status", free: false };
      return {
        ok: true,
        value: status !== null && status in HLR_LIVE ? HLR_LIVE[status]! : null,
      };
    });

  const lookupPhone = async (e164: string): Promise<PhoneVerdict> => {
    const line = await twice("TrestleIQ", async (attempt) => {
      const answer = await tregBody(deps, {
        step: `trestleiq#${attempt}`,
        endpoint: "trestleiq.people.phone.verify",
        method: "GET",
        query: { phone: e164 },
      });
      if (!answer.ok) return answer;
      if (answer.value.error !== null && answer.value.error !== undefined)
        return { ok: false, reason: "verifier error", free: false };
      // An answer without a validity verdict established nothing.
      if (typeof answer.value.is_valid !== "boolean")
        return { ok: false, reason: "no verdict", free: false };
      return { ok: true, value: answer.value };
    });
    if (line.is_valid === false) return "invalid_unassigned";
    const lineType = text(line.line_type);
    const type = lineType?.toLowerCase().replace(/[^a-z]/g, "") ?? "";
    if (SERVICE_LINES.has(type)) return lineVerdict({ live: null, lineType });
    if (type === "mobile") {
      let live: boolean | null;
      try {
        live = await mobileLive(e164);
      } catch (error) {
        // TrestleIQ's 2xx answer was billed, so this check is held for
        // review even when every HLR attempt was free.
        if (error instanceof VerifierUnsent)
          throw new VerifierFailure(error.message);
        throw error;
      }
      return lineVerdict({ live, lineType });
    }
    if (FIXED_LINES.has(type)) {
      // Trestle's activity score (0-100): how recently the line was in use.
      const score =
        typeof line.activity_score === "number" ? line.activity_score : null;
      const live =
        score === null ? null : score > 50 ? true : score < 20 ? false : null;
      return lineVerdict({ live, lineType });
    }
    return lineVerdict({ live: null, lineType });
  };

  return { hasMx, verifyEmail, parsePhone: libPhoneNumberParser, lookupPhone };
}
