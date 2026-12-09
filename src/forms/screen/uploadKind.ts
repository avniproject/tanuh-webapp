import type { UploadKind } from "@/api/mediaUpload";
import type { ElementDef } from "@/forms/engine/formDef";
import { keyValue } from "@/forms/engine/formDef";

/**
 * What a file question's drop zone takes. The form can say so itself with an `uploadKind` setting
 * on the question ("dicom", "scan" or "document"); without one it is read off the question's
 * concept name, so the Imaging & reports form works as the bundle names it: "… DICOM" questions
 * take DICOM only, "… ultrasound images" take DICOM or a picture, anything else is a document.
 */
export function uploadKindOf(element: ElementDef): UploadKind {
  const set = keyValue(element, "uploadKind");
  if (set === "dicom" || set === "scan" || set === "document") return set;
  const name = element.concept.name;
  if (/dicom/i.test(name)) return "dicom";
  if (/ultrasound images?/i.test(name)) return "scan";
  return "document";
}
