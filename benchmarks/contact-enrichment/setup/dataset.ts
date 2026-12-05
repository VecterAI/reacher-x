import { shuffled, seededRandom } from "../../core/random";
import {
  canonicalJson,
  hashBytes,
  type JsonValue,
} from "../../core/setup/manifest";
import {
  PEOPLE_PER_BUCKET,
  PERSONA_BUCKETS,
  anchorSchema,
  personSchema,
  type Anchor,
  type Person,
} from "./schema";

/**
 * Builds the frozen 120-person dataset: 30 per persona bucket, drawn with a
 * fixed seed so the draw can be repeated, and spread across each bucket's
 * sub-types (for example founders and creators) in proportion. People with
 * the same LinkedIn URL or X handle count once. The dataset and its anchors
 * stay in ignored local storage; only the SHA-256 goes into the manifest.
 */

// The profile slug and the handle, case-insensitive, so one person under two
// URL forms is still one person.
const identityKeys = (person: Person) => {
  const slug = person.linkedinUrl
    ? /\/in\/([^/?#]+)/.exec(person.linkedinUrl)?.[1]?.toLowerCase()
    : undefined;
  const keys = [
    ...(slug ? [`li:${slug}`] : []),
    ...(person.xHandle ? [`x:${person.xHandle.toLowerCase()}`] : []),
  ];
  return keys.length ? keys : [`id:${person.id}`];
};

/**
 * Drops repeats of the same person, keeping the first, or an anchor when the
 * repeats include one. Records that share a LinkedIn URL or an X handle,
 * directly or through another record (A and C share a URL, C and B a
 * handle), are one person.
 */
export function dedupePeople(
  people: readonly Person[],
  prefer: ReadonlySet<string> = new Set()
) {
  const parent = people.map((_, index) => index);
  const root = (index: number): number => {
    while (parent[index] !== index) {
      parent[index] = parent[parent[index]!]!;
      index = parent[index]!;
    }
    return index;
  };
  const owner = new Map<string, number>();
  people.forEach((person, index) => {
    for (const key of identityKeys(person)) {
      const other = owner.get(key);
      if (other === undefined) owner.set(key, index);
      else {
        // The earlier record stays the group's representative.
        const [first, second] = [root(other), root(index)].sort(
          (x, y) => x - y
        );
        parent[second!] = first!;
      }
    }
  });
  // A group keeps its first record, unless another of its records is one to
  // prefer (an anchor), which then stands for the group.
  const chosen = new Map<number, number>();
  people.forEach((person, index) => {
    const group = root(index);
    const current = chosen.get(group);
    if (
      current === undefined ||
      (prefer.has(person.id) && !prefer.has(people[current]!.id))
    )
      chosen.set(group, index);
  });
  const kept = new Set(chosen.values());
  return people.filter((_, index) => kept.has(index));
}

/** `count` people from one bucket, sub-types in proportion to their share. */
function drawBucket(people: readonly Person[], count: number, seed: number) {
  const random = seededRandom(seed);
  const groups = new Map<string, Person[]>();
  for (const person of shuffled(people, random)) {
    const key = person.personaSubType ?? "";
    groups.set(key, [...(groups.get(key) ?? []), person]);
  }
  const keys = [...groups.keys()].sort();
  // Largest-remainder shares, then fill any gap from what is left.
  const quotas = keys.map((key) => {
    const exact = (groups.get(key)!.length / people.length) * count;
    return { key, take: Math.floor(exact), rest: exact - Math.floor(exact) };
  });
  let missing = count - quotas.reduce((sum, item) => sum + item.take, 0);
  for (const quota of [...quotas].sort((a, b) => b.rest - a.rest)) {
    if (missing <= 0) break;
    quota.take += 1;
    missing -= 1;
  }
  return quotas.flatMap(({ key, take }) => groups.get(key)!.slice(0, take));
}

/**
 * The frozen draw. Throws when a bucket has fewer people than it needs, so a
 * short bucket is fixed at the source rather than silently shrunk. People in
 * `keep` (the anchors) are always drawn and fill their bucket's places first;
 * the rest of the bucket is drawn as usual.
 */
export function stratifiedDataset(
  candidates: readonly unknown[],
  seed: number,
  perBucket = PEOPLE_PER_BUCKET,
  keep: ReadonlySet<string> = new Set()
) {
  const parsed = candidates.map((item) => personSchema.safeParse(item));
  const invalid = parsed.flatMap((result, index) =>
    result.success
      ? []
      : [
          `record ${index}: ${result.error.issues.map((issue) => issue.path.join(".")).join(", ")}`,
        ]
  );
  // Field names and positions only, never values.
  if (invalid.length)
    throw new Error(
      `${invalid.length} record(s) do not match the input schema: ${invalid.slice(0, 10).join("; ")}`
    );
  const records = parsed.map((result) => result.data!);
  const people = dedupePeople(records, keep);
  // Results are joined to people by id, so two different people must not
  // share one. Positions only, never values.
  const firstAt = new Map<string, number>();
  const clashes = people.flatMap((person) => {
    const index = records.indexOf(person);
    const earlier = firstAt.get(person.id);
    if (earlier === undefined) firstAt.set(person.id, index);
    return earlier === undefined ? [] : [`records ${earlier} and ${index}`];
  });
  if (clashes.length)
    throw new Error(
      `${clashes.length} pair(s) of different people share an id: ${clashes.slice(0, 10).join("; ")}`
    );
  const missingKept = [...keep].filter(
    (id) => !people.some((person) => person.id === id)
  ).length;
  if (missingKept)
    throw new Error(
      `${missingKept} kept person(s) are not among the input records.`
    );
  return PERSONA_BUCKETS.flatMap((bucket, index) => {
    const inBucket = people.filter((person) => person.personaBucket === bucket);
    if (inBucket.length < perBucket)
      throw new Error(
        `Bucket ${bucket} has ${inBucket.length} people; it needs ${perBucket}.`
      );
    const kept = inBucket.filter((person) => keep.has(person.id));
    if (kept.length > perBucket)
      throw new Error(
        `Bucket ${bucket} has ${kept.length} kept people; it takes ${perBucket}.`
      );
    if (!kept.length) return drawBucket(inBucket, perBucket, seed + index);
    return [
      ...kept,
      ...drawBucket(
        inBucket.filter((person) => !keep.has(person.id)),
        perBucket - kept.length,
        seed + index
      ),
    ];
  });
}

/** The SHA-256 the manifest records for the frozen people and anchors. */
export function datasetDigest(
  people: readonly Person[],
  anchors: readonly Anchor[]
) {
  const value = {
    people: people.map((person) => personSchema.parse(person)),
    anchors: anchors.map((anchor) => anchorSchema.parse(anchor)),
  } as unknown as JsonValue;
  return hashBytes(canonicalJson(value));
}
