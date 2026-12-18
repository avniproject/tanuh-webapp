import { describe, expect, it } from "vitest";
import { failureLine, sizeText, zoneNote } from "./uploadNotes";

// What the upload zone promises must be what the code does (dicomClean.ts, mediaUpload.ts).
describe("zoneNote", () => {
  it("says what is blanked in a DICOM file and what stays", () => {
    const note = zoneNote("dicom");
    expect(note).toMatch(/patient's name and identifiers, dates/);
    expect(note).toMatch(/manufacturer's private data/);
    expect(note).toMatch(/UIDs\) for the study, series, image and device are replaced with new ones/);
    expect(note).toMatch(/make, model and software version remain/);
    expect(note).toMatch(/printed on the image itself/);
    // Compressed image data is kept byte for byte (dicomParse.ts fragments), text inside it included.
    expect(note).toMatch(/Text stored inside a compressed image is not removed\./);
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
