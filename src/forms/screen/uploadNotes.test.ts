import { describe, expect, it } from "vitest";
import { failureLine, zoneNote } from "./uploadNotes";

// What the upload zone promises must be what the code does (dicomClean.ts, mediaUpload.ts).
describe("zoneNote", () => {
  it("says what is blanked in a DICOM file and what stays", () => {
    const note = zoneNote("dicom");
    expect(note).toMatch(/patient's name and identifiers, dates/);
    expect(note).toMatch(/manufacturer's private data/);
    expect(note).toMatch(/UIDs\) are replaced with new ones/);
    expect(note).toMatch(/make, model and software version remain/);
    expect(note).toMatch(/printed on the image itself/);
    expect(note).not.toMatch(/\bher\b|woman|picture/i);
  });

  it("says that a JPG or PNG on an ultrasound zone goes up as it is", () => {
    expect(zoneNote("scan")).toMatch(/JPG and PNG files are uploaded as they are/);
    expect(zoneNote("scan")).toContain(zoneNote("dicom"));
  });

  it("says that report files go up as they are", () => {
    expect(zoneNote("document")).toMatch(/PDF, JPG and PNG files are uploaded as they are/);
    expect(zoneNote("document")).not.toMatch(/blanked/);
  });
});

describe("failureLine", () => {
  it("says which file failed when several were added at once", () => {
    expect(failureLine(1, 4, "Storage did not accept the file (error 403).")).toBe("File 2 of 4: Storage did not accept the file (error 403).");
    expect(failureLine(0, 1, "The upload stopped making progress.")).toBe("The upload stopped making progress.");
  });
});
