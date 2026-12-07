import { describe, expect, it } from "vitest";
import { DEIDENTIFY, SEQUENCE_TAGS, UID_TAGS } from "./deidentifyTags";

// The generated list (scripts/gen-deidentify-tags.mjs, dcmjs at a pinned commit): a few fields it
// must hold, so a regeneration that lost the list's shape fails here.
describe("the de-identification list", () => {
  it("holds the fields that say who she is, when, and on which machine", () => {
    expect(DEIDENTIFY.get(0x00100010)).toMatchObject({ name: "PatientName", vr: "PN", category: "her details" });
    expect(DEIDENTIFY.get(0x00100020)).toMatchObject({ name: "PatientID", category: "her details" });
    expect(DEIDENTIFY.get(0x00080020)).toMatchObject({ name: "StudyDate", vr: "DA", category: "dates" });
    expect(DEIDENTIFY.get(0x00181000)).toMatchObject({ name: "DeviceSerialNumber", category: "machine" });
    expect(DEIDENTIFY.get(0x00080080)).toMatchObject({ name: "InstitutionName", category: "hospital and staff" });
    expect(DEIDENTIFY.size).toBe(220);
  });

  it("knows which fields are sub-records and which hold UIDs", () => {
    expect(SEQUENCE_TAGS.has(0x00101002)).toBe(true); // Other Patient IDs Sequence
    expect(SEQUENCE_TAGS.has(0x00100010)).toBe(false);
    expect(UID_TAGS.has(0x00080018)).toBe(true); // SOP Instance UID
    expect(UID_TAGS.has(0x0020000d)).toBe(true); // Study Instance UID
  });
});
