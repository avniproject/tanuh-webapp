import type { MeResponse } from "./authContext";

// A clinician's programme modules come from the Avni user groups they are in. Nothing is managed
// here: adding someone to a group in Avni is what gives them the module.
export type ProgrammeKey = "oral" | "breast";

export interface Programme {
  key: ProgrammeKey;
  name: string;
  /** The Avni user groups that give the module: membership of any one is enough. */
  groups: string[];
  home: string;
}

/** The oral module's addresses. The bare `/pending`, `/review/<id>` and so on were its first, and still lead here. */
export const ORAL_HOME = "/oral-cancer-screening";
export const oralListPath = (mode: "pending" | "completed"): string => `${ORAL_HOME}/${mode}`;
export const oralReviewPath = (reviewUuid: string): string => `${ORAL_HOME}/review/${reviewUuid}`;
export const oralCasePath = (screeningUuid: string): string => `${ORAL_HOME}/case/${screeningUuid}`;
export const OLD_ORAL_PATHS = ["/pending", "/completed", "/review", "/case"];

/** The breast module's address. `/breast` was its first address and still leads here. */
export const BREAST_HOME = "/breast-cancer-screening";
export const OLD_BREAST_HOME = "/breast";
export const breastSubjectPath = (screeningUuid: string): string => `${BREAST_HOME}/subject/${screeningUuid}`;

export const PROGRAMMES: Record<ProgrammeKey, Programme> = {
  oral: {
    key: "oral",
    name: "Oral Cancer Screening",
    // "Physician" is the group's name before its rename to match the breast group. It stays here
    // until every organisation (UAT, staging, production) has been renamed.
    groups: ["Oral Cancer Clinician", "Physician"],
    home: oralListPath("pending"),
  },
  breast: {
    key: "breast",
    name: "Breast Cancer Screening",
    groups: ["Breast Cancer Clinician"],
    home: BREAST_HOME,
  },
};

const ORDER: ProgrammeKey[] = ["oral", "breast"];

export function allocatedProgrammes(me: MeResponse): ProgrammeKey[] {
  const groups = new Set((me.myUserGroups ?? []).filter((g) => !g.voided).map((g) => g.groupName));
  return ORDER.filter((key) => PROGRAMMES[key].groups.some((g) => groups.has(g)));
}

export function landingPath(programmes: ProgrammeKey[]): string {
  return programmes.length ? PROGRAMMES[programmes[0]].home : "/no-programme";
}

const under = (pathname: string, root: string): boolean => pathname === root || pathname.startsWith(`${root}/`);

/** The programme a screen belongs to, or null for a screen outside the programme modules. */
export function programmeOfPath(pathname: string): ProgrammeKey | null {
  if (under(pathname, BREAST_HOME) || under(pathname, OLD_BREAST_HOME)) return "breast";
  if (under(pathname, ORAL_HOME) || OLD_ORAL_PATHS.some((p) => under(pathname, p))) return "oral";
  return null;
}

/** Where one of the oral module's first addresses now lives, or null for any other address. */
export function movedOralPath(pathname: string): string | null {
  return OLD_ORAL_PATHS.some((p) => under(pathname, p)) ? `${ORAL_HOME}${pathname}` : null;
}

/**
 * Whether the header shows its row of modules: when there is more than one to switch between, or when
 * the only one carries a count the user should see (the breast module's open cases).
 */
export const showsSections = (sections: ReadonlyArray<{ count: number | null }>): boolean =>
  sections.length > 1 || sections.some((s) => s.count !== null);
