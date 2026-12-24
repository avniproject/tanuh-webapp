import { describe, expect, it } from "vitest";
import { failureLine, noteInline, sizeText, zoneNote } from "./uploadNotes";

// What the upload zone promises must be what the code does (dicomClean.ts, mediaUpload.ts).
describe("zoneNote", () => {
  it("says what is removed from a DICOM file and what is not", () => {
    const note = zoneNote("dicom").join(" ");
    expect(note).toMatch(/Names, IDs, dates and hospital details are removed before upload/);
    // Pixel data is never touched, and compressed image data is kept byte for byte (dicomParse.ts fragments).
    expect(note).toMatch(/Text on or inside the image itself is not removed/);
    expect(note).toMatch(/Check the image for a name or ID/);
    expect(note).not.toMatch(/\bher\b|woman|picture/i);
  });

  it("says that a JPG or PNG on an ultrasound zone goes up as it is", () => {
    const note = zoneNote("scan").join(" ");
    expect(note).toMatch(/DICOM files: names, IDs, dates and hospital details are removed/);
    expect(note).toMatch(/JPG and PNG files are uploaded as they are/);
    expect(note).toMatch(/Text on or inside any image is not removed/);
  });

  it("says that report files go up as they are", () => {
    const note = zoneNote("document").join(" ");
    expect(note).toMatch(/PDF, JPG and PNG files are uploaded as they are/);
    expect(note).not.toMatch(/removed before upload/);
  });

  // Workbook row 28: a doctor reads the (i) note at a glance, so it is three short lines at most.
  it("keeps each (i) note to three short lines", () => {
    for (const kind of ["dicom", "scan"] as const) {
      expect(zoneNote(kind).length).toBeLessThanOrEqual(3);
      for (const line of zoneNote(kind)) expect(line.length).toBeLessThanOrEqual(70);
    }
  });
});

// Workbook row 28: the DICOM note repeated under every zone; it now sits behind an (i) button.
describe("noteInline", () => {
  it("keeps the long DICOM and ultrasound notes behind the (i) button", () => {
    expect(noteInline("dicom")).toBe(false);
    expect(noteInline("scan")).toBe(false);
  });

  it("keeps the short report note under its zone", () => {
    expect(noteInline("document")).toBe(true);
  });
});

describe("failureLine", () => {
  it("says which file failed when several were added at once, by its place and size, never its name", () => {
    // Not "File 2": the uploaded rows below are numbered "File 1", "File 2"… in the order they finished.
    expect(failureLine(1, 4, 56_000_000, "Storage did not accept the file (error 403).")).toBe(
      "The 2nd of the 4 files added (56.0 MB): Storage did not accept the file (error 403).",
    );
    expect(failureLine(10, 12, 2_000, "x")).toBe("The 11th of the 12 files added (2 KB): x");
    expect(failureLine(0, 1, 409, "The upload stopped making progress.")).toBe("The upload stopped making progress.");
  });
});

describe("sizeText", () => {
  it("gives a size in the unit that reads sensibly", () => {
    expect(sizeText(409)).toBe("409 bytes");
    expect(sizeText(38_200)).toBe("38 KB");
    expect(sizeText(56_046_000)).toBe("56.0 MB");
  });
});
