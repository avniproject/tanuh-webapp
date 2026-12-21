// The colours, radii and fonts of the programme shell and the Breast Cancer Screening screens, used
// in `sx` props. The header keeps the Clinician Review design ("Clinician Review v3 - TANUH"). The
// page values below it repeat the app's MUI theme (src/theme/index.ts), so the breast screens look
// like the oral review screens (PE-316).

export const CR = {
  shellFont: '"Poppins", system-ui, -apple-system, "Segoe UI", Roboto, sans-serif',
  font: '-apple-system, BlinkMacSystemFont, Inter, "Segoe UI", Roboto, sans-serif',
  page: "#f3f4f6",
  surface: "#ffffff",
  text: "rgba(0,0,0,0.87)",
  textSecondary: "rgba(0,0,0,0.6)",
  textTertiary: "rgba(0,0,0,0.75)",
  textMuted: "rgba(0,0,0,0.38)",
  brand: "#2563eb",
  brandPressed: "#1d4ed8",
  heading: "rgba(0,0,0,0.87)",
  border: "rgba(0,0,0,0.12)",
  inputBorder: "rgba(0,0,0,0.23)",
  divider: "rgba(0,0,0,0.08)",
  tableHead: "#f9fafb",
  hover: "#f9fafb",
  selected: "#eff6ff",
  navHover: "#f3f4f6",
  segment: "#e5e7eb",
  headerFrom: "#11303a",
  headerTo: "#123f42",
  avatar: "#4fc2a2",
  avatarText: "#0f3b40",
  error: "#d32f2f",
  errorSubtle: "#fdeded",
  // A step that is done (breast case page): MUI's success green, and its alert background.
  done: "#2e7d32",
  doneSubtle: "#edf7ed",
  doneHover: "#e2f1e2",
  doneBorder: "rgba(46,125,50,0.5)",
  shadow: "0 4px 16px rgba(0,0,0,.12)",
  radius: { card: "6px", panel: "6px", input: "6px", pill: "999px" },
} as const;

export type Tone = "high" | "low" | "submitted" | "draft" | "idle";

/** Background and text of a status pill. */
export const TONES: Record<Tone, { bg: string; fg: string }> = {
  high: { bg: "rgba(211,47,47,0.12)", fg: "#c62828" },
  low: { bg: "rgba(46,125,50,0.12)", fg: "#1b5e20" },
  submitted: { bg: "rgba(46,125,50,0.12)", fg: "#1b5e20" },
  draft: { bg: "rgba(237,108,2,0.12)", fg: "#e65100" },
  idle: { bg: "rgba(117,117,117,0.12)", fg: "#424242" },
};

/** The base text style of a Clinician Review screen. */
export const crText = { fontFamily: CR.font, color: CR.text } as const;
