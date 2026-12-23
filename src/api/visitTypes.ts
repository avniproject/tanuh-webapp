import { http } from "@/auth/httpClient";
import { getEncounterCacheScope } from "./encounters";

const asked = new Map<string, Promise<Set<string>>>();

/**
 * The names of the visit types the organisation has, read once per sign-in and page load; anybody signed in may read
 * them. Avni answers a request for a type it does not know with visits of every type, so ask here first. `needed`: they
 * are read again when one of these was missing, as an administrator may have added it since.
 */
export async function visitTypes(needed: string[] = []): Promise<Set<string>> {
  const key = getEncounterCacheScope() ?? "";
  const kept = asked.get(key);
  const known = kept && (await kept);
  if (known && needed.every((name) => known.has(name))) return known;
  const read = http.get<Array<{ name: string }>>("/web/encounterType/v2").then((r) => new Set(r.data.map((t) => t.name)));
  asked.set(key, read);
  read.catch(() => asked.delete(key));
  return read;
}
