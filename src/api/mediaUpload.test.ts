import { describe, expect, it } from "vitest";
import { MAX_UPLOAD_BYTES, extensionOf, storedFileName, storedUrl, uploadRefusal, uploadsEnabled } from "./mediaUpload";

describe("uploadRefusal", () => {
  it("takes only .dcm in a DICOM zone", () => {
    expect(uploadRefusal({ name: "MG_L_CC.dcm", size: 38_200_000 }, "dicom")).toBeNull();
    expect(uploadRefusal({ name: "MG_L_CC.DCM", size: 1 }, "dicom")).toBeNull();
    expect(uploadRefusal({ name: "report.pdf", size: 1 }, "dicom")).toMatch(/DICOM/);
    expect(uploadRefusal({ name: "no-extension", size: 1 }, "dicom")).toMatch(/DICOM/);
  });

  it("takes PDF and ordinary images in a document zone", () => {
    for (const name of ["a.pdf", "a.jpg", "a.jpeg", "a.png"]) {
      expect(uploadRefusal({ name, size: 1 }, "document")).toBeNull();
    }
    expect(uploadRefusal({ name: "a.dcm", size: 1 }, "document")).toMatch(/PDF/);
    expect(uploadRefusal({ name: "a.docx", size: 1 }, "document")).toMatch(/PDF/);
  });

  it("refuses a file over 100 MB and an empty one", () => {
    expect(uploadRefusal({ name: "a.dcm", size: MAX_UPLOAD_BYTES }, "dicom")).toBeNull();
    expect(uploadRefusal({ name: "a.dcm", size: MAX_UPLOAD_BYTES + 1 }, "dicom")).toMatch(/100 MB/);
    expect(uploadRefusal({ name: "a.dcm", size: 0 }, "dicom")).toMatch(/empty/);
  });
});

describe("storedFileName", () => {
  it("keeps the extension and drops the rest of the original name", () => {
    const name = storedFileName("Lakshmi_N_JSS0038_L_CC.dcm", "11111111-2222-3333-4444-555555555555");
    expect(name).toBe("11111111-2222-3333-4444-555555555555.dcm");
    expect(name).not.toMatch(/Lakshmi|JSS0038/);
  });

  it("lower-cases the extension", () => {
    expect(storedFileName("REPORT.PDF", "id")).toBe("id.pdf");
    expect(extensionOf("a.b.JPeG")).toBe("jpeg");
  });
});

describe("storedUrl", () => {
  it("cuts the signature off the upload link", () => {
    expect(storedUrl("https://bucket.s3.ap-south-1.amazonaws.com/org/abc.dcm?X-Amz-Signature=zz&X-Amz-Expires=600")).toBe(
      "https://bucket.s3.ap-south-1.amazonaws.com/org/abc.dcm",
    );
    expect(storedUrl("https://bucket/org/abc.dcm")).toBe("https://bucket/org/abc.dcm");
  });
});

describe("ultrasound zones", () => {
  it("take DICOM and ordinary images, not PDF", () => {
    for (const name of ["USG_L.dcm", "usg.jpg", "usg.png"]) expect(uploadRefusal({ name, size: 1 }, "scan")).toBeNull();
    expect(uploadRefusal({ name: "report.pdf", size: 1 }, "scan")).toMatch(/DICOM/);
  });
});

describe("uploadsEnabled", () => {
  it("is on unless the site sets the switch to false", () => {
    expect(uploadsEnabled(undefined)).toBe(true);
    expect(uploadsEnabled("")).toBe(true);
    expect(uploadsEnabled("true")).toBe(true);
    expect(uploadsEnabled("false")).toBe(false);
    expect(uploadsEnabled(" FALSE ")).toBe(false);
  });
});
