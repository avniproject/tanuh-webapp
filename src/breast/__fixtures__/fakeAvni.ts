// Avni's side of the encounter API, as far as saving a form needs it.
import { vi } from "vitest";
import type { PatchEncounterBody, UpsertEncounterBody } from "@/api/encounters";
import type { EncounterApiResponse } from "@/api/types";
import { BREAST_VISITS, type ClinicianFormKey } from "../breastConcepts";

/** The one hospital of the clinicians' area, and one that a test may add to it. */
export const HOSPITAL = { uuid: "h1", name: "Devanahalli MC", type: "Mammography Centre" };
export const SECOND_HOSPITAL = { uuid: "h2", name: "KMCH", type: "Mammography Centre" };
/** A place is sent as its uuid, and given back by its name and that of the place it lies in. A record comes back with its fields in an order of Avni's own. */
function inWords(value: unknown): unknown {
  const place = [HOSPITAL, SECOND_HOSPITAL].find((h) => h.uuid === value);
  if (place) return { [place.type]: place.name, Taluk: "Devanahalli" };
  const records = Array.isArray(value) && value.every((v) => !!v && typeof v === "object");
  return records ? value.map((record) => Object.fromEntries(Object.entries(record).reverse())) : value;
}

/**
 * Avni holding these visits. A create with a reference it has replaces that visit's answers, a partial update is merged
 * into them and a null takes one off, and each save is marked with who made it and when, a new visit with who began it.
 */
export function fakeAvni(visits: EncounterApiResponse[] = [], me = "dr.one") {
  const held = [...visits];
  let saves = 0;
  const marked = (audit: EncounterApiResponse["audit"]) => ({ ...audit, "Last modified at": `2026-12-22T10:00:0${++saves}.000Z`, "Last modified by": me });
  const given = (observations: Record<string, unknown>) => Object.fromEntries(Object.entries(observations).flatMap(([name, v]) => (v === null ? [] : [[name, inWords(v)]])));
  const put = (visit: EncounterApiResponse) => {
    const at = held.findIndex((v) => v.ID === visit.ID);
    held.splice(at < 0 ? held.length : at, 1, visit);
    return visit;
  };
  const create = vi.fn(async (body: UpsertEncounterBody) => {
    const same = held.find((v) => !!v["External ID"] && v["External ID"] === body["External ID"]);
    const blank = { ID: `new-${saves + 1}`, Voided: false, "Earliest scheduled date": null, "Max scheduled date": null, "Cancel date time": null };
    const audit = marked(same ? same.audit : { "Created by": me });
    return put({ ...blank, ...same, ...body, observations: given(body.observations), audit } as unknown as EncounterApiResponse);
  });
  const patch = vi.fn(async (uuid: string, { observations, ...rest }: PatchEncounterBody) => {
    const visit = held.find((v) => v.ID === uuid)!;
    return put({ ...visit, ...rest, observations: given({ ...visit.observations, ...observations }), audit: marked(visit.audit) });
  });
  const visitsNow = vi.fn(async (of: ClinicianFormKey) => held.filter((v) => v["Encounter type"] === BREAST_VISITS[of].name));
  return { held, create, patch, visitsNow };
}

/** What axios throws when no answer came back. */
export const lostReply = () => Object.assign(new Error("Network Error"), { isAxiosError: true });
/** What it throws when Avni answers with an error. */
export const answered = (status: number) => Object.assign(new Error(String(status)), { isAxiosError: true, response: { status, data: "" } });
/** What it throws when a request is refused before it reaches Avni: a 403 with a web page. */
export const turnedAway = () => Object.assign(answered(403), { response: { status: 403, data: "<html>\r\n<head><title>403 Forbidden</title></head>\r\n</html>" } });
