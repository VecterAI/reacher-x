import type { Exchange } from "../../../core/calls/http";
import type { ContactKind, LookupOutcome, Person } from "../../setup/schema";
import {
  amount,
  asList,
  asRecord,
  contact,
  contacts,
  linkedInUrlToSend,
  LookupStop,
  notApplicable,
  recordBody,
  requireSecret,
  responseHeader,
  runLookup,
  type LiveLookupDeps,
} from "../outcome";

/**
 * Renidly's Email and Phone APIs, called with our own key. Every answer
 * comes in one envelope, `{success, statusCode, message, errors, data}`, and
 * reports the credits it used in `X-Credits-Consumed`. Work emails only.
 * https://renidly.com (docs copied for #171)
 */
const BASE = "https://renidly.com";
const KEY = "LINKDAPI_API_KEY";

/** The envelope's `data` (null for an opted-out person); a failure envelope ends the lookup as an error. */
function envelopeData(exchange: Exchange) {
  const body = recordBody(exchange, exchange.response.body);
  const status = exchange.response.status;
  // The person asked Renidly not to share their data: nothing to find, unbilled.
  if (status === 403 && body.error_code === "OPTED_OUT") return null;
  if (status < 200 || status >= 300 || body.success !== true)
    throw new LookupStop(
      "error",
      `${exchange.step} failed (HTTP ${status}, success ${String(body.success)}).`
    );
  return asRecord(body.data);
}

export async function renidlyLookup(
  deps: LiveLookupDeps,
  person: Person,
  kind: ContactKind
): Promise<LookupOutcome> {
  const apiKey = requireSecret(deps.secrets, KEY);
  const byName =
    person.firstName !== null &&
    person.lastName !== null &&
    person.companyDomain !== null;
  if (!person.linkedinUrl && !(kind === "email" && byName))
    return notApplicable("renidly", person, kind);

  return runLookup(
    deps,
    { providerId: "renidly", person, kind, billing: "credits" },
    async (context) => {
      const send = async (path: string, query: Record<string, string>) => {
        const exchange = await context.send({
          step: `renidly:${kind}`,
          method: "GET",
          url: `${BASE}${path}`,
          query,
          secretHeaders: { "X-renidly-apikey": apiKey },
        });
        // Read first, so a failed but billed call still reports its credits.
        context.setCredits(
          amount(responseHeader(exchange, "x-credits-consumed"))
        );
        return envelopeData(exchange);
      };

      if (kind === "phone") {
        const data = await send("/api/phones/v1/find", {
          url: linkedInUrlToSend(person.linkedinUrl!),
        });
        if (data?.found !== true) return { contacts: [] };
        return {
          contacts: contacts(
            asList(data.phones).map((item) => {
              const phone = asRecord(item);
              // Listed for several people, such as a company switchboard:
              // not this person's own number.
              if (phone.is_shared === true) return null;
              const type = [phone.type, phone.line_type]
                .filter((part) => typeof part === "string" && part.trim())
                .join("/");
              return contact(phone.phone, type);
            })
          ),
        };
      }

      const data = person.linkedinUrl
        ? await send("/api/emails/v1/find/linkedin", {
            url: linkedInUrlToSend(person.linkedinUrl),
          })
        : await send("/api/emails/v1/find", {
            first_name: person.firstName!,
            last_name: person.lastName!,
            domain: person.companyDomain!,
          });
      if (data?.found !== true) return { contacts: [] };
      return { contacts: contacts([contact(data.email, data.confidence)]) };
    }
  );
}
