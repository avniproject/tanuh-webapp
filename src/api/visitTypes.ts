import { http } from "@/auth/httpClient";
import { getEncounterCacheScope } from "./encounters";

const asked = new Map<string, Promise<Set<string>>>();

/**
 * The names of the visit types the organisation has, read once per sign-in and page load; anybody signed in may read
 * them. Avni answers a request for a type it does not know with visits of every type, so ask here first.
 */
export function visitTypes(): Promise<Set<string>> {
  const key = getEncounterCacheScope() ?? "";
  const known = asked.get(key);
  if (known) return known;
  const read = http.get<Array<{ name: string }>>("/web/encounterType/v2").then((r) => new Set(r.data.map((t) => t.name)));
  asked.set(key, read);
  read.catch(() => asked.delete(key));
  return read;
}
