import { describe, expect, it } from "vitest";
import { DEIDENTIFY, SEQUENCE_TAGS, UID_TAGS, deidentifyField, standardVr } from "./deidentifyTags";

// The generated list (scripts/gen-deidentify-tags.mjs: DICOM PS3.15 Table E.1-1 and PS3.6 at a pinned
// edition, plus dcmjs's list): fields it must hold, so a regeneration that lost the list's shape fails.
describe("the de-identification list", () => {
  it("holds the fields that say who she is, when, and on which machine", () => {
    expect(DEIDENTIFY.get(0x00100010)).toMatchObject({ name: "PatientName", vr: "PN", category: "her details" });
    expect(DEIDENTIFY.get(0x00100020)).toMatchObject({ name: "PatientID", category: "her details" });
    expect(DEIDENTIFY.get(0x00080020)).toMatchObject({ name: "StudyDate", vr: "DA", category: "dates" });
    expect(DEIDENTIFY.get(0x00181000)).toMatchObject({ name: "DeviceSerialNumber", category: "machine" });
    expect(DEIDENTIFY.get(0x00080080)).toMatchObject({ name: "InstitutionName", category: "hospital and staff" });
  });

  it("holds the standard's identifiers that dcmjs's list leaves out", () => {
    // Requested Procedure ID, placer and filler order numbers, Institution Code Sequence,
    // Scheduled Procedure Step ID, Content Creator's Name.
    for (const tag of [0x00401001, 0x00402016, 0x00402017, 0x00080082, 0x00400009, 0x00700084]) {
      expect(DEIDENTIFY.has(tag), tag.toString(16)).toBe(true);
    }
    // The standard's table less its UID rows, with dcmjs's list on top.
    expect(DEIDENTIFY.size).toBeGreaterThanOrEqual(600);
  });

  it("matches overlay fields in every overlay group", () => {
    expect(deidentifyField(0x60004000)).toMatchObject({ name: "OverlayComments", vr: "LT" });
    expect(deidentifyField(0x601e3000)).toMatchObject({ name: "OverlayData" });
    expect(deidentifyField(0x60000010)).toBeUndefined(); // Overlay Rows: not identifying
  });

  it("leaves UIDs to the UID rule", () => {
    expect(DEIDENTIFY.has(0x00080018)).toBe(false); // SOP Instance UID
  });

  it("knows every standard field's value type, which are sub-records and which hold UIDs", () => {
    expect(standardVr(0x00100010)).toBe("PN");
    expect(standardVr(0x00280010)).toBe("US");
    expect(standardVr(0x00020016)).toBe("AE"); // file meta: Source Application Entity Title
    expect(standardVr(0x00291010)).toBeUndefined(); // private
    expect(SEQUENCE_TAGS.has(0x00101002)).toBe(true); // Other Patient IDs Sequence
    expect(SEQUENCE_TAGS.has(0x00100010)).toBe(false);
    expect(UID_TAGS.has(0x00080018)).toBe(true);
    expect(UID_TAGS.has(0x0020000d)).toBe(true);
  });
});
