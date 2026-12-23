import { describe, expect, it } from "vitest";
import { counted, uploadsGoing, uploadsQuestion, whenUploadsChange } from "./uploadsGoing";

// SF032: the logo, the page trail, Sign out and the browser's Back button left a case during an upload without a word,
// and the file ended up in storage with nothing pointing to it.
describe("files on their way to storage", () => {
  it("are counted until each has ended, however it ends", async () => {
    let land: (link: string) => void = () => {};
    let fail: (why: Error) => void = () => {};
    const first = counted(() => new Promise<string>((done) => (land = done)));
    const second = counted(() => new Promise<string>((_, refuse) => (fail = refuse)));
    expect(uploadsGoing()).toBe(2);
    land("link");
    expect(await first).toBe("link");
    expect(uploadsGoing()).toBe(1);
    fail(new Error("refused"));
    await expect(second).rejects.toThrow("refused");
    expect(uploadsGoing()).toBe(0);
  });

  // Found in a test on 23 Dec 2026: the question at Sign out went on saying that a file was uploading after it was in.
  it("tell whoever wants to know each time one more goes or has ended", async () => {
    const heard: number[] = [];
    const stop = whenUploadsChange(() => heard.push(uploadsGoing()));
    let land: () => void = () => {};
    const first = counted(() => new Promise<void>((done) => (land = done)));
    await expect(counted(() => Promise.reject(new Error("refused")))).rejects.toThrow("refused");
    expect(heard).toEqual([1, 2, 1]);
    land();
    await first;
    expect(heard).toEqual([1, 2, 1, 0]);
    stop();
    await counted(() => Promise.resolve());
    expect(heard).toHaveLength(4);
  });

  it("are asked about before the case is left or the user signs out", () => {
    expect(uploadsQuestion(1, "leave")).toEqual({
      title: "A file is still uploading",
      text: "If you leave now, it is not added to the case. Stay on this page until the upload has finished.",
      go: "Leave without it",
    });
    expect(uploadsQuestion(2, "sign out")).toEqual({
      title: "2 files are still uploading",
      text: "If you sign out now, they are not added to the case. Stay on this page until the uploads have finished.",
      go: "Sign out without them",
    });
  });

  // A submitted form is never saved by itself: she waited as asked, and the file still reached nobody.
  it("need Update as well on a form that was submitted before", () => {
    expect(uploadsQuestion(1, "leave", true).text).toBe("If you leave now, it is not added to the case. Stay on this page until the upload has finished, then press Update.");
    expect(uploadsQuestion(3, "leave", true).text).toBe("If you leave now, they are not added to the case. Stay on this page until the uploads have finished, then press Update.");
  });
});
