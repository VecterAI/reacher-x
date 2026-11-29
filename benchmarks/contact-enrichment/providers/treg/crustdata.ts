import type { ContactKind, LookupOutcome, Person } from "../../setup/schema";
import { nationalToE164 } from "../../validation/phone";
import {
  asList,
  asRecord,
  contact,
  contacts,
  linkedInUrlToSend,
  LookupStop,
  notApplicable,
  okBody,
  requireSecret,
  runLookup,
  value,
  type LiveLookupDeps,
} from "../outcome";

/**
 * Crustdata's real-time person enrichment through Treg, by LinkedIn URL only,
 * asking for business emails or phone numbers alone (each adds credits).
 * https://docs.crustdata.com
 */
const API_VERSION = "2025-11-01";
const FIELDS = {
  email: ["contact.business_emails"],
  phone: ["contact.phone_numbers_info"],
} as const;

/**
 * A detailed phone with its calling code, when the number came without one:
 * from `country_code`, else read in the item's ISO `country`. A number valid
 * in neither stays as given (and is graded malformed).
 */
function withCallingCode(phone: Record<string, unknown>) {
  const number = value(phone.phone_number);
  if (!number || number.startsWith("+")) return number;
  const code = value(phone.country_code)?.replace(/^\+/, "");
  if (code && /^\d{1,3}$/.test(code))
    return `+${code} ${number.replace(/^0+/, "")}`;
  const country = value(phone.country);
  return (country && nationalToE164(number, country)) ?? number;
}

/** The answer's rows, whether Treg passed the array through or wrapped it in `output`. */
function answerRows(body: unknown) {
  const rows = Array.isArray(body) ? body : asRecord(body).output;
  if (!Array.isArray(rows))
    throw new LookupStop("error", "Crustdata returned an unreadable body.");
  return rows.map(asRecord);
}

export async function crustdataLookup(
  deps: LiveLookupDeps,
  person: Person,
  kind: ContactKind
): Promise<LookupOutcome> {
  requireSecret(deps.secrets, "TREG_TOKEN");
  const linkedinUrl = person.linkedinUrl;
  if (!linkedinUrl) return notApplicable("crustdata", person, kind);
  return runLookup(
    deps,
    { providerId: "crustdata", person, kind, billing: "treg" },
    async (context) => {
      const exchange = await context.treg({
        step: `crustdata:${kind}`,
        endpoint: "crustdata.people.enrich",
        body: {
          professional_network_profile_urls: [linkedInUrlToSend(linkedinUrl)],
          fields: [...FIELDS[kind]],
        },
        headers: { "x-api-version": API_VERSION },
      });
      const [row] = answerRows(okBody(exchange));
      const [match] = asList(row?.matches);
      if (!match) return { contacts: [] };
      const found = asRecord(asRecord(asRecord(match).person_data).contact);
      if (kind === "email")
        return {
          contacts: contacts(
            asList(found.business_emails).map((item) => {
              const email = asRecord(item);
              return contact(email.email, email.status);
            })
          ),
        };
      const detailed = contacts(
        asList(found.phone_numbers_info).map((item) => {
          const phone = asRecord(item);
          return contact(withCallingCode(phone), phone.type);
        })
      );
      return {
        contacts: detailed.length
          ? detailed
          : contacts(asList(found.phone_numbers).map((raw) => contact(raw))),
      };
    }
  );
}
