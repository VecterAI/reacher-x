import type { ContactKind, LookupOutcome, Person } from "../setup/schema";
import type { ContactLookup } from "./catalog";
import { clayLookup } from "./direct/clay";
import { contextLookup } from "./direct/context";
import { renidlyLookup } from "./direct/renidly";
import type { LiveLookupDeps } from "./outcome";
import { apolloLookup } from "./treg/apollo";
import { crustdataLookup } from "./treg/crustdata";
import { sixtyfourLookup } from "./treg/sixtyfour";

export type { LiveLookupDeps } from "./outcome";

/**
 * The live lookups of #171, one adapter per contender. Provider trouble
 * comes back as an error or timeout outcome; a missing key or routine is a
 * setup error and throws. Run through `lookupOrSkip`, so a provider only
 * sees people it can take.
 */
const ADAPTERS: Readonly<
  Record<
    string,
    (
      deps: LiveLookupDeps,
      person: Person,
      kind: ContactKind
    ) => Promise<LookupOutcome>
  >
> = {
  renidly: renidlyLookup,
  context: contextLookup,
  clay: clayLookup,
  apollo: apolloLookup,
  crustdata: crustdataLookup,
  sixtyfour: sixtyfourLookup,
};

export function liveLookup(deps: LiveLookupDeps): ContactLookup {
  return async (spec, person, kind) => {
    const adapter = ADAPTERS[spec.id];
    if (!adapter || !Object.hasOwn(ADAPTERS, spec.id))
      throw new Error(`No live adapter for provider ${spec.id}.`);
    if (!spec.kinds.includes(kind))
      throw new Error(`Provider ${spec.id} does not look up ${kind}.`);
    return adapter(deps, person, kind);
  };
}
