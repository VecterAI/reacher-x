import { tregOutput } from "../../../people-search/tools/treg/treg";
import type { ContactKind, LookupOutcome, Person } from "../../setup/schema";
import {
  asList,
  contact,
  contacts,
  linkedInUrlToSend,
  okBody,
  recordBody,
  requireSecret,
  runLookup,
  type LiveLookupDeps,
} from "../outcome";

/**
 * Sixtyfour's research agents through Treg: the professional email finder
 * (work emails only, never the personal product) and the phone finder. A
 * lookup often takes a minute or two. https://docs.sixtyfour.ai
 */
const TIMEOUT_MS = 300_000;

/** The lead: every identifier we hold. */
export function sixtyfourLead(person: Person) {
  return Object.fromEntries(
    Object.entries({
      name: person.fullName,
      company: person.company,
      domain: person.companyDomain,
      linkedin: person.linkedinUrl && linkedInUrlToSend(person.linkedinUrl),
    }).filter(([, field]) => field !== null)
  );
}

export async function sixtyfourLookup(
  deps: LiveLookupDeps,
  person: Person,
  kind: ContactKind
): Promise<LookupOutcome> {
  requireSecret(deps.secrets, "TREG_TOKEN");
  return runLookup(
    deps,
    { providerId: "sixtyfour", person, kind, billing: "treg" },
    async (context) => {
      const lead = sixtyfourLead(person);
      const exchange = await context.treg(
        kind === "email"
          ? {
              step: "sixtyfour:email",
              endpoint: "sixtyfour.people.email.find.work",
              body: { lead, mode: "PROFESSIONAL" },
              timeoutMs: TIMEOUT_MS,
            }
          : {
              step: "sixtyfour:phone",
              endpoint: "sixtyfour.people.phone.find",
              body: { lead },
              timeoutMs: TIMEOUT_MS,
            }
      );
      const body = tregOutput(recordBody(exchange, okBody(exchange)));
      if (kind === "email")
        // Each email is an [address, status, type] tuple, best first.
        return {
          contacts: contacts(
            asList(body.email).map((item) => {
              const [address, status, type] = asList(item);
              const label = [status, type]
                .filter((part) => typeof part === "string" && part.trim())
                .join(" ");
              return contact(address, label);
            })
          ),
        };
      // One string; several numbers may arrive comma- or semicolon-separated.
      const phone = typeof body.phone === "string" ? body.phone : "";
      return {
        contacts: contacts(phone.split(/[,;]/).map((raw) => contact(raw))),
      };
    }
  );
}
