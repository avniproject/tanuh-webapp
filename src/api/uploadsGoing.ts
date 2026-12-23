// How many files are on their way to storage (mediaUpload.ts), for whoever is about to take the page away from under
// them. Kept apart from the upload code, which is loaded only with the case page.
let going = 0;
const told = new Set<() => void>();

export const uploadsGoing = (): number => going;

/** Calls `then` each time one more is on its way, or one has ended. Returns how to stop that. */
export function whenUploadsChange(then: () => void): () => void {
  told.add(then);
  return () => void told.delete(then);
}

function count(by: 1 | -1): void {
  going += by;
  told.forEach((then) => then());
}

export async function counted<T>(upload: () => Promise<T>): Promise<T> {
  count(1);
  try {
    return await upload();
  } finally {
    count(-1);
  }
}

/**
 * What is asked when somebody leaves, or signs out, while files upload (UploadingDialog.tsx). `update`: they go on a form
 * that was submitted before, which nothing saves by itself.
 */
export function uploadsQuestion(files: number, doing: "leave" | "sign out", update = false): { title: string; text: string; go: string } {
  const one = files === 1;
  return {
    title: one ? "A file is still uploading" : `${files} files are still uploading`,
    text: `If you ${doing} now, ${one ? "it is" : "they are"} not added to the case. Stay on this page until ${one ? "the upload has" : "the uploads have"} finished${update ? ", then press Update" : ""}.`,
    go: `${doing === "leave" ? "Leave" : "Sign out"} without ${one ? "it" : "them"}`,
  };
}
