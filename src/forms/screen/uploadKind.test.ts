import { describe, expect, it } from "vitest";
import type { ElementDef } from "@/forms/engine/formDef";
import { uploadKindOf } from "./uploadKind";

const question = (name: string, keyValues: ElementDef["keyValues"] = []): ElementDef => ({
  uuid: "e",
  name,
  displayOrder: 1,
  type: "MultiSelect",
  mandatory: false,
  rule: null,
  keyValues,
  concept: { uuid: "c", name, dataType: "File", answers: [], keyValues: [], unit: null, lowAbsolute: null, highAbsolute: null },
  parentUuid: null,
  validFormat: null,
});

describe("uploadKindOf", () => {
  it("reads the kind off the Imaging & reports question names", () => {
    expect(uploadKindOf(question("PS Left CC mammogram DICOM"))).toBe("dicom");
    expect(uploadKindOf(question("PS Other mammogram views DICOM"))).toBe("dicom");
    expect(uploadKindOf(question("PS Right breast ultrasound images"))).toBe("scan");
    expect(uploadKindOf(question("PS Mammogram report"))).toBe("document");
    expect(uploadKindOf(question("PS Ultrasound report"))).toBe("document");
    expect(uploadKindOf(question("PS Biopsy report"))).toBe("document");
    expect(uploadKindOf(question("PS Additional documents"))).toBe("document");
  });

  it("lets the form set the kind itself", () => {
    expect(uploadKindOf(question("PS Mammogram report", [{ key: "uploadKind", value: "dicom" }]))).toBe("dicom");
    expect(uploadKindOf(question("PS Left breast mammogram DICOM", [{ key: "uploadKind", value: "nonsense" }]))).toBe("dicom");
  });
});
