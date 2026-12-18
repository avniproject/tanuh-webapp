import qrcode from "qrcode-generator";

// PE-317: the self-breast-examination video, offered three ways once the woman says she would
// like to see it: a code to scan with her own phone, a link, and a button that plays it here.
// The address is the one the programme gave on 4 Dec 2026; a site can point at another with
// VITE_BREAST_SELF_EXAM_VIDEO_URL.
export const SELF_EXAM_VIDEO_URL: string =
  (import.meta.env.VITE_BREAST_SELF_EXAM_VIDEO_URL ?? "").trim() || "https://bc-portal-dev.tanuh.ai/BCD_SBC.mp4";

/** The dark squares of the QR code for a text, row by row. */
export function qrModules(text: string): boolean[][] {
  const code = qrcode(0, "M"); // 0: the smallest size that holds the text
  code.addData(text);
  code.make();
  const size = code.getModuleCount();
  return Array.from({ length: size }, (_, r) => Array.from({ length: size }, (_, c) => code.isDark(r, c)));
}

