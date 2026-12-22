import type { Answers, FieldValue, Row } from "@/forms/engine/answers";

// PE-317: a file question's answer is changed by uploads that finish in their own time, after the
// screen that started them has moved on. Each change is therefore worked out from the answer as it
// stands when it is applied, never from the list the screen held when the upload began: two uploads
// finishing before the form redraws would otherwise each write a list holding only their own file.

/** A change to make to the answer as it stands when it is applied. */
export type FieldChange = (current: FieldValue | undefined) => FieldValue | undefined;
/** A new answer, or a change to the answer as it stands. */
export type FieldUpdate = FieldValue | undefined | FieldChange;

export const applyUpdate = (current: FieldValue | undefined, update: FieldUpdate): FieldValue | undefined =>
  typeof update === "function" ? update(current) : update;

const rowsOf = (answers: Answers, groupUuid: string): Row[] => (answers[groupUuid] as Row[] | undefined) ?? [];

const files = (current: FieldValue | undefined): string[] => (Array.isArray(current) ? current : []);

/** Adds an uploaded file's stored link to a file answer. */
export const withFile =
  (link: string) =>
  (current: FieldValue | undefined): FieldValue =>
    [...files(current), link];

/** Takes a file's link out of a file answer; the answer is cleared with its last file. */
export const withoutFile =
  (link: string) =>
  (current: FieldValue | undefined): FieldValue | undefined => {
    const next = files(current).filter((l) => l !== link);
    return next.length ? next : undefined;
  };

/**
 * What the form says while files are uploading. A save, a step change or a reload in that time
 * would leave the file in storage with nothing on the form pointing to it, so they wait.
 */
export function uploadingNote(count: number): string | null {
  if (count <= 0) return null;
  return count === 1
    ? "1 file is still uploading. Save, or leave this step, once it has finished; otherwise it is not kept."
    : `${count} files are still uploading. Save, or leave this step, once they have finished; otherwise they are not kept.`;
}

/**
 * A change to one cell of a question-group row, applied to the answers as they stand then: two files
 * finishing together in rows of one group are both kept, as at the top of the form.
 */
export function withRowChange(answers: Answers, groupUuid: string, index: number, conceptUuid: string, change: FieldUpdate): Answers {
  const rows = rowsOf(answers, groupUuid);
  return { ...answers, [groupUuid]: rows.map((row, i) => (i === index ? { ...row, [conceptUuid]: applyUpdate(row[conceptUuid], change) } : row)) };
}

/** A group with one more record, still empty. */
export const withNewRow = (answers: Answers, groupUuid: string): Answers => ({ ...answers, [groupUuid]: [...rowsOf(answers, groupUuid), {}] });

/** A group without one of its records. The others stay whole, with what is hidden in them. */
export const withoutRow = (answers: Answers, groupUuid: string, index: number): Answers => ({
  ...answers,
  [groupUuid]: rowsOf(answers, groupUuid).filter((_, i) => i !== index),
});
