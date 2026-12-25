import type {
  CrossPlatformEntity,
  LookupOutcome,
  ProviderId,
} from "../setup/schema";
import { toSeedInput } from "../setup/dataset";
import { contenderSupportsEntity } from "./catalog";
import { contextAdapter } from "./direct/context";
import { exaAdapter } from "./direct/exa";
import { firecrawlAdapter } from "./direct/firecrawl";
import { happenstanceAdapter } from "./direct/happenstance";
import { parallelAdapter } from "./direct/parallel";
import { monidAdapter } from "./routers/monid";
import { sixtyfourAdapter } from "./routers/sixtyfour";
import { tregAdapter } from "./routers/treg";
import type { CrossPlatformAdapter, LookupContext } from "./outcome";

export const CROSS_PLATFORM_ADAPTERS: Readonly<
  Record<ProviderId, CrossPlatformAdapter>
> = {
  happenstance: happenstanceAdapter,
  sixtyfour: sixtyfourAdapter,
  context: contextAdapter,
  exa: exaAdapter,
  firecrawl: firecrawlAdapter,
  parallel: parallelAdapter,
  treg: tregAdapter,
  monid: monidAdapter,
};

export type ContenderExecutionResult =
  | Readonly<{ kind: "not_sent"; reason: string }>
  | Readonly<{ kind: "executed"; outcome: LookupOutcome }>;

export async function runContenderForEntity(
  providerId: ProviderId,
  entity: CrossPlatformEntity,
  context: LookupContext
): Promise<ContenderExecutionResult> {
  if (!contenderSupportsEntity(providerId, entity)) {
    return {
      kind: "not_sent",
      reason: `Contender ${providerId} does not support ${entity.kind} entities.`,
    };
  }
  const adapter = CROSS_PLATFORM_ADAPTERS[providerId];
  const seed = toSeedInput(entity);
  const outcome = await adapter.lookup(seed, context);
  return { kind: "executed", outcome };
}
