// What the breast module reads by name from Avni. Everything else on the forms comes from the
// form definitions at run time; these are the few names the list and the header need, and the
// visit types the module is built on. They mirror round uat49_breast_general_encounters.
import type { EncounterApiResponse } from "@/api/types";

export const BREAST_VISITS = {
  screening: {
    name: "Breast Cancer Screening",
    uuid: "6f68e18e-37fa-5d07-bfa1-1bce583202ec",
    formUuid: "c8708a3b-9d3b-43d8-8d8b-fcf7d2a861ef",
    idCode: "BCS",
  },
  assessment: {
    name: "Breast Cancer Risk Assessment",
    uuid: "3150ee10-1082-5c7a-a886-6fb79f411bac",
    formUuid: "985c8b0d-9787-5345-96ad-81b1af76cc05",
    idCode: "BRA",
  },
  clinician: {
    name: "Breast Clinician Assessment",
    uuid: "41c01d89-08b3-5db7-8274-01cf06018a39",
    formUuid: "b4cbc312-63ce-571a-b84f-fb2d5e0a610d",
    idCode: "BCL",
  },
  // PE-317. The visit hospital staff record imaging results and reports on. Field workers have no
  // access to it in Avni. Round uat70_breast_imaging.
  imaging: {
    name: "Breast Imaging and Reports",
    uuid: "f56772d4-f017-5c48-9634-3039b68a5bdb",
    formUuid: "bb7c5dce-f9a2-5430-b704-b7bd5768fdb8",
    idCode: "BIR",
  },
} as const;

/** The three forms hospital staff fill, in the order they are filled. */
export type ClinicianFormKey = "assessment" | "imaging" | "clinician";
export const CLINICIAN_FORM_KEYS: ClinicianFormKey[] = ["assessment", "imaging", "clinician"];
export const CLINICIAN_FORMS: Record<ClinicianFormKey, { title: string; submit: string }> = {
  assessment: { title: "Detailed assessment", submit: "Submit" },
  imaging: { title: "Imaging & reports", submit: "Submit imaging & reports" },
  clinician: { title: "Clinician review", submit: "Submit" },
};

/**
 * What a clinician form's External ID in Avni begins with: the form and the screening it answers. A visit that was
 * booked first carries its own ID after it, since Avni takes each External ID once.
 */
export const formReference = (form: ClinicianFormKey, screeningUuid: string): string => `breast-${form}-${screeningUuid}`;
const FORM_REFERENCE = /^breast-(?:assessment|imaging|clinician)-(.+)$/;
type Reference = string | null | undefined;
/** Whether an External ID is such a reference, to whichever screening. */
export const isFormReference = (externalId: Reference): boolean => FORM_REFERENCE.test(externalId ?? "");
/** Whether an External ID says that its form answers this screening. */
export function answersScreening(externalId: Reference, screeningUuid: string): boolean {
  const named = externalId?.match(FORM_REFERENCE)?.[1];
  return named === screeningUuid || !!named?.startsWith(`${screeningUuid}-`);
}
/** What takes its place on a draft that was discarded: left as it is, that visit is no case's form any more (discard.ts). */
export const discardedReference = (visitUuid: string): string => `discarded-${visitUuid}`;
export const isDiscarded = (externalId: Reference): boolean => !!externalId?.startsWith("discarded-");
/** Who began a form as it stands. One that was discarded and filled in since bears that mark until it is saved here: whoever saved it last has filled it in. */
export const begunBy = (visit: Pick<EncounterApiResponse, "External ID" | "audit"> | null): string | undefined =>
  visit?.audit?.[isDiscarded(visit["External ID"]) ? "Last modified by" : "Created by"] ?? undefined;

export const BREAST_OBS = {
  refer: "PS Refer for breast care",
  anySymptoms: "PS Any breast symptoms",
  riskClass: "PS Risk Class",
  riskProbability: "PS Risk Probability",
  riskModel: "PS Risk Model",
  // PE-317. What the model says pushed the risk up. No model writes this yet: the name is the one
  // proposed to the field-app work that will, and the screen says so until an answer arrives.
  contributingFactors: "PS Risk contributing factors",
  age: "PS Age years",
  referTo: "PS Breast referral - refer to",
  facility: "PS Breast referral facility",
  otherFacility: "PS Breast referral other facility",
  encounterId: "Encounter ID",
} as const;

/**
 * Screening answers the read-only Initial screening step leaves out: the risk class, which the
 * Risk and referral panel shows, and three texts the questionnaire writes for the patient on the
 * phone (a result line addressed to her, advice, and an instruction to tap a QR image), which are not
 * true on a clinician's screen.
 */
export const SCREENING_VIEW_SKIP: ReadonlySet<string> = new Set([
  BREAST_OBS.riskClass,
  "PS Breast risk result summary",
  "PS Breast screening advice",
  "PS Self-breast examination video QR",
]);

/** PE-317: the Detailed assessment question that offers the self-examination video. */
export const SELF_EXAM_VIDEO_QUESTION = "PS Wants self-examination video";

export const HIGH_RISK = "HIGH RISK";
export const LOW_RISK = "LOW RISK";

// PE-317: answers the app itself writes on the clinician-filled forms. A form saved before these
// existed carries no status and counts as submitted.
export const FORM_STATUS_OBS = {
  assessment: "PS Assessment form status",
  clinician: "PS Clinician form status",
  imaging: "PS Imaging form status",
} as const;
export const FORM_DRAFT = "Draft";
export const FORM_SUBMITTED = "Submitted";

// The clinician's own conclusion, on the Clinician review. Two of its answers say that something is still
// to happen, a biopsy or a recall (imaging.ts, biopsyWait and recallAdvised).
export const REVIEW_OBS = {
  finalDiagnosis: "PS Final diagnosis",
} as const;

export const CASE_OBS = {
  status: "PS Case status",
  completedBy: "PS Case completed by",
  completedOn: "PS Case completed on",
} as const;
export const CASE_COMPLETED = "Completed";
export const CASE_OPEN = "Open";
