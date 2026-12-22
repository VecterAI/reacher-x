import type { ContactKind, LookupOutcome, Person } from "../../setup/schema";
import {
  amount,
  asRecord,
  contact,
  contacts,
  linkedInUrlToSend,
  LookupStop,
  okBody,
  recordBody,
  requireSecret,
  runLookup,
  value,
  type LiveLookupDeps,
} from "../outcome";

/**
 * Context.dev's Answers API researches the live web and answers in our JSON
 * shape, with its sources. It bills credits on success only: 100 in ultra
 * mode, 10 in fast. https://docs.context.dev/api-reference/web-extraction/answers
 */
const ENDPOINT = "https://api.context.dev/v1/web/answers";
const KEY = "CONTEXT_DEV_API_KEY";
// Ultra research can run for minutes; fast answers within the default.
const TIMEOUT_MS = { ultra: 300_000, fast: 120_000 } as const;

// What the model writes when it found nothing, though asked for null.
const EMPTY = new Set(["null", "none", "n/a", "unknown", "not found"]);

// The answer object, also when it arrives as a JSON string; undefined when
// it cannot be read.
function jsonContent(raw: unknown): unknown {
  if (typeof raw !== "string") return raw;
  try {
    return JSON.parse(raw) as unknown;
  } catch {
    return undefined;
  }
}

/** The task: who the person is, by every identifier we hold, and what to return. */
export function contextTask(person: Person, kind: ContactKind) {
  const identifiers = [
    person.company && `company: ${person.company}`,
    person.companyDomain && `company domain: ${person.companyDomain}`,
    person.linkedinUrl && `LinkedIn: ${linkedInUrlToSend(person.linkedinUrl)}`,
    person.xHandle && `X: @${person.xHandle}`,
  ].filter(Boolean);
  const who = identifiers.length
    ? `${person.fullName} (${identifiers.join("; ")})`
    : person.fullName;
  return kind === "email"
    ? `Find the professional (work) email address of ${who}. Return it as work_email with the URL of the page where it appears as source_url. If you cannot find it, return null for both.`
    : `Find the direct phone number of ${who}, in international format. Return it as phone with the URL of the page where it appears as source_url. If you cannot find it, return null for both.`;
}

export async function contextLookup(
  deps: LiveLookupDeps,
  person: Person,
  kind: ContactKind
): Promise<LookupOutcome> {
  const apiKey = requireSecret(deps.secrets, KEY);
  return runLookup(
    deps,
    { providerId: "context", person, kind, billing: "credits" },
    async (context) => {
      const field = kind === "email" ? "work_email" : "phone";
      const exchange = await context.send({
        step: `context:${kind}`,
        method: "POST",
        url: ENDPOINT,
        body: {
          task: contextTask(person, kind),
          mode: deps.contextMode,
          json_format: { [field]: "", source_url: "" },
        },
        secretHeaders: { authorization: `Bearer ${apiKey}` },
        timeoutMs: TIMEOUT_MS[deps.contextMode],
      });
      // 500 means the research found no usable evidence, and is not billed.
      if (exchange.response.status === 500) {
        context.setCredits(0);
        return { contacts: [] };
      }
      if (exchange.response.status === 504)
        throw new LookupStop("timeout", `${exchange.step} timed out (504).`);
      const body = recordBody(exchange, okBody(exchange));
      context.setCredits(amount(asRecord(body.key_metadata).credits_consumed));
      const content = jsonContent(body.json_content);
      // A null answer is the "not found" the task asks for.
      if (content === null) return { contacts: [] };
      if (typeof content !== "object")
        throw new LookupStop("error", `${exchange.step} returned no answer.`);
      const found = value(asRecord(content)[field]);
      if (!found || EMPTY.has(found.toLowerCase())) return { contacts: [] };
      return { contacts: contacts([contact(found)]) };
    }
  );
}
