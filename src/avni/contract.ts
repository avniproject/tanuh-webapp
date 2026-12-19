// What this app needs from the Avni organisation it runs against: every encounter type, form, concept, answer,
// user group and location type it reads or writes. The org's bundle and this app change in different repos, and
// a rename or a removed answer on one side used to break the other silently (PE-414: the breast list compared a
// referral with "Yes" after a rule began writing it as ["Yes"]).
//
// avni-contract.json is written from this file (`npm run contract`) and checked against an org by
// avni-implementation-ops (scripts/webapp_contract.py): before a bundle is uploaded, against the webapp ref the
// target site runs, and before this app is deployed, against the target's latest export. contract.test.ts fails
// while the JSON is stale, and while a constant naming an Avni concept is missing here.
//
// required  missing on the org breaks a screen or a save. Set `feature` instead for references the code guards
//           until the org has them (the check lists those, it does not fail on them).
// access    "write" when this app saves the value: a missing concept then fails the save, not just a read.
// answers   answer names the code compares or writes; each must be an active answer of the concept.
// listTolerant  the code reads a coded value as a name OR a one-item list (codedAnswerName and its kin). A
//           concept a decision rule writes arrives as a list, so a coded read that is not list-tolerant fails.
import * as tc from "@/constants/tanuhConcepts";
import * as dm from "@/forms/diagnosisMapping";
import * as bc from "@/breast/breastConcepts";
import { BIOPSY_STATUS, IMAGING_OBS, IMAGING_PERFORMED } from "@/breast/imaging";
import { PROGRAMMES } from "@/auth/programmes";
import { PROGRAMME_MANAGER_GROUP } from "@/auth/roles";

export type Access = "read" | "write";

export interface ContractConcept {
  name: string;
  uuid?: string;
  legacyNames?: string[];
  access: Access;
  answers?: string[];
  /** Answers are compared case-insensitively by the code (e.g. IMAGING_PERFORMED). */
  answersAnyCase?: boolean;
  listTolerant?: boolean;
  feature?: string;
  module: "oral" | "breast" | "shared";
}

export interface ContractEncounterType {
  name: string;
  uuid: string;
  formUuid?: string;
  access: Access;
  module: "oral" | "breast";
}

export interface AvniContract {
  version: 1;
  features: Record<string, string>;
  subjectTypes: { uuid: string }[];
  encounterTypes: ContractEncounterType[];
  forms: { uuid: string; module: "oral" | "breast" }[];
  concepts: ContractConcept[];
  /** Each entry: the groups any one of which gives access, and the privileges that group needs. */
  groups: { anyOf: string[]; purpose: string; encounterPrivileges?: Record<string, string[]>; subjectPrivileges?: Record<string, string[]> }[];
  addressLevelTypes: string[];
  /** Read by name off the subject; may be core Individual fields rather than org concepts. Informational. */
  personFields: string[];
}

/** Features whose references the code guards until the org carries them. */
export const FEATURES: Record<string, string> = {
  "high-risk-model":
    "avni-product#1910: the integration service (#131) writes the model's values and review category; the review writes the agreement only when a result exists",
  "breast-risk-factors": "PE-317: no model writes the contributing factors yet; the screen says so until an answer arrives",
};

const ref = (r: { name: string; uuid: string; legacyNames?: readonly string[] }) => ({
  name: r.name,
  ...(r.uuid ? { uuid: r.uuid } : {}),
  ...(r.legacyNames?.length ? { legacyNames: [...r.legacyNames] } : {}),
});
const values = (o: Record<string, string>): string[] => [...new Set(Object.values(o))];
const oral = (r: Parameters<typeof ref>[0], extra: Partial<ContractConcept> = {}): ContractConcept => ({
  ...ref(r), access: "read", module: "oral", ...extra,
});
const breast = (name: string, extra: Partial<ContractConcept> = {}): ContractConcept => ({
  name, access: "read", module: "breast", ...extra,
});

const photoConcepts: ContractConcept[] = tc.PHOTO_SLOTS.flatMap((slot) => {
  const p = tc.PHOTO_CONCEPTS[slot];
  return [p.image, p.healthWorkerVerdict, p.aiVerdict, p.physicianVerdict].map((r) => oral(r));
});

const oralConcepts: ContractConcept[] = [
  ...Object.values(tc.HABIT_CONCEPTS).map((r) => oral(r)),
  oral(tc.SYMPTOMS_CONCEPT, { answers: ["Yes"], listTolerant: true }),
  { ...ref(tc.ENCOUNTER_ID_CONCEPT), access: "write", module: "shared" },
  oral(tc.PATIENT_ID_CONCEPT),
  oral(tc.REVIEWED_ORAL_SCREENING_CONCEPT, { access: "write" }),
  ...photoConcepts,
  oral(tc.REVIEW_CONCEPTS.classification, { access: "write", answers: values(dm.CLASSIFICATION) }),
  oral(tc.REVIEW_CONCEPTS.provisionalDiagnosis, { access: "write", answers: [...dm.DIAGNOSES] }),
  oral(tc.REVIEW_CONCEPTS.provisionalSubType, { access: "write", answers: [...dm.SUB_TYPES] }),
  oral(tc.REVIEW_CONCEPTS.highLowRisk, { access: "write", answers: values(dm.RISK) }),
  oral(tc.REVIEW_CONCEPTS.opmdDiagnoses),
  oral(tc.REVIEW_CONCEPTS.recommendedAction, { access: "write", answers: values(dm.ACTION) }),
  oral(tc.REVIEW_CONCEPTS.notes, { access: "write" }),
  oral(tc.REVIEW_CONCEPTS.reviewTimestamp, { access: "write" }),
  oral(tc.ORAL_IMAGE_GROUP),
  oral(tc.ORAL_IMAGE_GROUP_CHILD.image),
  oral(tc.ORAL_IMAGE_GROUP_CHILD.aiVerdict),
  oral(tc.ORAL_SCREENING_GROUP),
  oral(tc.AI_VERDICT_GROUP),
  oral(tc.AI_VERDICT_GROUP_CHILD.verdict),
  oral(tc.REVIEW_IMAGE_GROUP, { access: "write" }),
  oral(tc.REVIEW_IMAGE_GROUP_CHILD.acceptableQuality, { access: "write", answers: values(tc.QUALITY_VALUES) }),
  oral(tc.REVIEW_IMAGE_GROUP_CHILD.physicianVerdict, { access: "write", answers: values(tc.VERDICT_VALUES) }),
  oral(tc.REVIEW_IMAGE_GROUP_CHILD.highestRiskPhoto, { access: "write", answers: [tc.QUALITY_VALUES.yes] }),
  ...Object.values(tc.VISUAL_EXAM_CONCEPTS).map((r) => oral(r)),
  oral(tc.ANY_SUSPICIOUS_LESION_CONCEPT, { answers: ["Yes"], listTolerant: true }),
  oral(tc.PLACE_OF_REFERRAL_CONCEPT),
  oral(tc.MODEL_RESULT_CONCEPT, { answers: values(tc.MODEL_RESULT_VALUES), listTolerant: true, feature: "high-risk-model" }),
  oral(tc.MODEL_STATUS_CONCEPT, { answers: values(tc.MODEL_STATUS_VALUES), listTolerant: true, feature: "high-risk-model" }),
  oral(tc.MODEL_VERSION_CONCEPT, { feature: "high-risk-model" }),
  oral(tc.MODEL_RUN_TIME_CONCEPT, { feature: "high-risk-model" }),
  oral(tc.REVIEW_CATEGORY_CONCEPT, { answers: values(tc.REVIEW_CATEGORY_VALUES), listTolerant: true, feature: "high-risk-model" }),
  oral(tc.MODEL_AGREEMENT_CONCEPT, { access: "write", feature: "high-risk-model" }),
  oral(tc.OCSHR_RESULT_CONCEPT, { answers: values(tc.OCSHR_RESULT_VALUES), listTolerant: true }),
  oral(tc.RANDOM_SAMPLE_ID_CONCEPT),
  oral(tc.EDGE_AI_VERDICT_CONCEPT),
  oral(tc.IN_REVIEW_BY_CONCEPT, { access: "write" }),
  oral(tc.IN_REVIEW_SINCE_CONCEPT, { access: "write" }),
  oral(tc.OCSHR_CALL_MADE_CONCEPT),
  oral(tc.OCSHR_PROBABILITY_CONCEPT),
  oral(tc.OCSHR_VERSION_CONCEPT),
  oral(tc.OCSHR_STATUS_CONCEPT),
  oral(tc.OCSHR_ERROR_CONCEPT),
  oral(tc.OCSHR_ERROR_CODE_CONCEPT),
  oral(tc.OCSHR_PROCESSED_TIME_CONCEPT),
  oral(tc.QC_STATUS_CONCEPT, { answers: values(tc.QC_STATUS_VALUES), listTolerant: true }),
  // Answers the review path compares with that no constant above names (moved from the org repo's old check).
  oral({ name: "Alcohol Consumption", uuid: tc.HABIT_CONCEPTS.alcohol.uuid }, { answers: ["Current"] }),
];

const breastConcepts: ContractConcept[] = [
  breast(bc.BREAST_OBS.refer, { answers: ["Yes"], listTolerant: true }),
  breast(bc.BREAST_OBS.anySymptoms, { answers: ["Yes"], listTolerant: true }),
  breast(bc.BREAST_OBS.riskClass, { answers: [bc.HIGH_RISK, bc.LOW_RISK], listTolerant: true }),
  breast(bc.BREAST_OBS.riskProbability),
  breast(bc.BREAST_OBS.riskModel),
  breast(bc.BREAST_OBS.contributingFactors, { feature: "breast-risk-factors" }),
  breast(bc.BREAST_OBS.age),
  breast(bc.BREAST_OBS.referTo),
  breast(bc.BREAST_OBS.facility),
  breast(bc.BREAST_OBS.otherFacility),
  breast(bc.SELF_EXAM_VIDEO_QUESTION),
  ...Object.values(bc.FORM_STATUS_OBS).map((n) =>
    breast(n, { access: "write", answers: [bc.FORM_DRAFT, bc.FORM_SUBMITTED], listTolerant: true }),
  ),
  breast(bc.CASE_OBS.status, { access: "write", answers: [bc.CASE_COMPLETED, bc.CASE_OPEN], listTolerant: true }),
  breast(bc.CASE_OBS.completedBy, { access: "write" }),
  breast(bc.CASE_OBS.completedOn, { access: "write" }),
  breast(IMAGING_OBS.performed, { answers: values(IMAGING_PERFORMED), answersAnyCase: true, listTolerant: true }),
  breast(IMAGING_OBS.mammogramBirads, { listTolerant: true }),
  breast(IMAGING_OBS.density, { listTolerant: true }),
  breast(IMAGING_OBS.ultrasoundBirads, { listTolerant: true }),
  breast(IMAGING_OBS.biopsyStatus, { answers: values(BIOPSY_STATUS), listTolerant: true }),
  breast(IMAGING_OBS.biopsyResult, { listTolerant: true }),
  breast(IMAGING_OBS.groundTruth, { access: "write", listTolerant: true }),
];

/** One entry per concept name; a name referenced twice keeps the stricter use and every answer. */
function merge(list: ContractConcept[]): ContractConcept[] {
  const by = new Map<string, ContractConcept>();
  for (const c of list) {
    const was = by.get(c.name);
    if (!was) {
      by.set(c.name, { ...c, ...(c.answers ? { answers: [...c.answers] } : {}) });
      continue;
    }
    if (c.access === "write") was.access = "write";
    if (c.uuid && !was.uuid) was.uuid = c.uuid;
    if (c.answers) was.answers = [...new Set([...(was.answers ?? []), ...c.answers])];
    if (c.listTolerant) was.listTolerant = true;
    if (!c.feature) delete was.feature;
  }
  return [...by.values()].sort((a, b) => a.name.localeCompare(b.name));
}

export function buildContract(): AvniContract {
  const oralGroups = PROGRAMMES.oral.groups;
  return {
    version: 1,
    features: FEATURES,
    subjectTypes: Object.values(tc.SUBJECT_TYPE).map((uuid) => ({ uuid })),
    encounterTypes: [
      // listEncounters and scheduleEncounter address these BY NAME: a rename on the org breaks them even with the uuid unchanged.
      { ...tc.ENCOUNTER_TYPE.oralScreening, access: "read", module: "oral" },
      { ...tc.ENCOUNTER_TYPE.clinicianReviewForm, access: "write", module: "oral" },
      { ...tc.ENCOUNTER_TYPE.highRiskFollowUp, access: "write", module: "oral" },
      { ...tc.ENCOUNTER_TYPE.referralSlip, access: "write", module: "oral" },
      ...Object.entries(bc.BREAST_VISITS).map(([key, v]) => ({
        name: v.name,
        uuid: v.uuid,
        formUuid: v.formUuid,
        access: (key === "screening" ? "read" : "write") as Access,
        module: "breast" as const,
      })),
    ],
    forms: Object.values(tc.FORM).map((uuid) => ({ uuid, module: "oral" as const })),
    concepts: merge([...oralConcepts, ...breastConcepts]),
    groups: [
      {
        anyOf: [...oralGroups],
        purpose: "oral module: lists screenings, saves reviews, schedules referrals",
        encounterPrivileges: {
          [tc.ENCOUNTER_TYPE.clinicianReviewForm.name]: ["View visit", "Perform visit", "Edit visit", "Cancel visit"],
          [tc.ENCOUNTER_TYPE.oralScreening.name]: ["View visit"],
          [tc.ENCOUNTER_TYPE.highRiskFollowUp.name]: ["Schedule visit", "View visit"],
        },
        subjectPrivileges: { Patient: ["View subject"] },
      },
      { anyOf: [...PROGRAMMES.breast.groups], purpose: "breast module" },
      { anyOf: [PROGRAMME_MANAGER_GROUP], purpose: "Data Quality screens" },
    ],
    // The pending list's filters and the referral places (moved from the org repo's old check).
    addressLevelTypes: ["State", "District", "Taluka", "Village", "Taluka Hospital"],
    personFields: ["Date of birth", "Gender"],
  };
}
