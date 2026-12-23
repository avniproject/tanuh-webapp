import { describe, expect, it } from "vitest";
import type { Answers } from "@/forms/engine/answers";
import { coded, el, given, made, womanWith } from "./__fixtures__/womanCase";
import { memoryStorage } from "./__fixtures__/memoryStorage";
import { asideNote, asideRows, putBackNote, withAside } from "./aside";
import { asideMarks, clearAsides, dropAside, loadAside, setAside, type Aside } from "./asideStore";
import type { Draft, DraftScope } from "./drafts";

const me: DraftScope = { orgId: 1071, userUuid: "dr-a" };
const at = "2026-12-22T08:20:00.000Z";
const uuid = (name: string) => el("imaging", name).concept.uuid;
const copy = (answers: Answers, changed?: string[]): Draft => ({ answers, savedAt: at, basedOn: "v1", visit: "i", caseId: "P7BCS001", update: true, changed });
const birads4 = coded("imaging", "PS Mammogram BI-RADS", "BI-RADS 4");
const density = coded("imaging", "PS Breast density", "C · heterogeneously dense");
const mammogram = coded("imaging", "PS Imaging performed", "Mammogram");
/** The form as a colleague saved it. */
const saved = (observations: Record<string, unknown>) => womanWith({}, { imaging: made("imaging", "i", "2026-12-03T05:00:00.000Z", { "PS Imaging form status": "Submitted", ...observations }) });
const texts = (woman: ReturnType<typeof saved>, aside: Aside) => asideRows(woman, "imaging", aside).map((r) => [r.element.concept.name, r.mine, r.saved]);
/** The version of the form that is in Avni instead. */
const savedBy = (who: string, ID = "i") => ({ ...made("imaging", ID, "2026-12-03T05:00:00.000Z", {}), audit: { "Last modified by": who } }) as ReturnType<typeof made>;

describe("answers that somebody else's save kept out of Avni", () => {
  const kept = (instead: ReturnType<typeof made> | null, ...copies: Draft[]) => {
    const s = memoryStorage();
    copies.forEach((c) => setAside(s, me, "s", "imaging", c, instead));
    return { s, aside: loadAside(s, me, "s", "imaging")! };
  };
  const keep = (...copies: Draft[]) => kept(savedBy("dr.two"), ...copies);

  it("are those that were changed, a cleared one among them, and not the rest of the form", () => {
    const { aside } = keep(copy({ ...mammogram, ...birads4 }, [uuid("PS Mammogram BI-RADS"), uuid("PS Breast density")]));
    expect(aside).toEqual({ answers: { ...birads4, [uuid("PS Breast density")]: null }, savedAt: at, caseId: "P7BCS001", by: "dr.two" });
  });

  // 23 Dec 2026: a colleague discarded a draft while its writer had it open. Only the last answer typed was kept for them.
  it("are all answers given, once the visit they were begun on is not the case's form any more", () => {
    const [all, last] = [{ ...mammogram, ...birads4, ...density }, [uuid("PS Breast density")]];
    expect(kept(null, copy(all, last)).aside).toMatchObject({ answers: all, by: null });
    expect(kept(savedBy("dr.two", "another"), copy(all, last)).aside.answers).toEqual(all);
    expect(kept(savedBy("dr.two"), copy(all, last)).aside.answers).toEqual(density);
    // Kept before the visit was noted: only that the form is gone can be told.
    expect(kept(savedBy("dr.two"), { ...copy(all, last), visit: undefined }).aside.answers).toEqual(density);
  });

  it("are all answers given, in a copy kept before the changed ones were noted", () => {
    expect(keep(copy({ ...mammogram, ...birads4, ...given("imaging", "PS Breast density", "") })).aside.answers).toEqual({ ...mammogram, ...birads4 });
  });

  it("add to those set aside before, the later answer to a question taking the place of the earlier", () => {
    const [first, second] = [copy({ ...birads4, ...density }, Object.keys({ ...birads4, ...density })), copy(coded("imaging", "PS Mammogram BI-RADS", "BI-RADS 2"), [uuid("PS Mammogram BI-RADS")])];
    expect(keep(first, { ...second, savedAt: "2026-12-22T09:00:00.000Z" }).aside).toMatchObject({
      answers: { ...coded("imaging", "PS Mammogram BI-RADS", "BI-RADS 2"), ...density },
      savedAt: "2026-12-22T09:00:00.000Z",
    });
  });

  // 23 Dec 2026: what a form had from Avni took the place of an answer set aside earlier, once that form was discarded.
  it("stay over what a form merely had from Avni when it is gone later, but not over what was changed on it", () => {
    const [birads, densityOf] = [uuid("PS Mammogram BI-RADS"), uuid("PS Breast density")];
    const birads2 = coded("imaging", "PS Mammogram BI-RADS", "BI-RADS 2");
    const s = memoryStorage();
    setAside(s, me, "s", "imaging", copy(birads4, [birads]), savedBy("dr.two"));
    expect(setAside(s, me, "s", "imaging", copy({ ...mammogram, ...birads2, ...density }, [densityOf]), null).answers).toEqual({ ...mammogram, ...birads4, ...density });
    expect(setAside(s, me, "s", "imaging", copy({ ...mammogram, ...density }, [birads]), null).answers).toEqual({ ...mammogram, ...density, [birads]: null });
  });

  it("belong to one user, one case and one form, and go with that user's sign-out", () => {
    const { s } = keep(copy(birads4));
    const other: DraftScope = { orgId: 1071, userUuid: "dr-b" };
    setAside(s, other, "s", "imaging", copy(birads4), null);
    setAside(s, me, "s2", "clinician", copy(birads4), null);
    expect([...asideMarks(s, me).keys()]).toEqual(["s|imaging", "s2|clinician"]);
    dropAside(s, me, "s", "imaging");
    expect([...asideMarks(s, me).keys()]).toEqual(["s2|clinician"]);
    clearAsides(s, me);
    expect([asideMarks(s, me).size, asideMarks(s, other).size]).toEqual([0, 1]);
  });

  it("do not stop the page where the browser's storage cannot be used", () => {
    const broken = new Proxy({} as Storage, {
      get: () => {
        throw new Error("SecurityError");
      },
    });
    expect(() => setAside(broken, me, "s", "imaging", copy(birads4), null)).not.toThrow();
    expect(loadAside(broken, me, "s", "imaging")).toBeNull();
    expect(asideMarks(broken, me).size).toBe(0);
    expect(() => clearAsides(broken, me)).not.toThrow();
  });
});

describe("what is shown of them", () => {
  const aside = (answers: Record<string, unknown>) => ({ answers, savedAt: at }) as Aside;

  it("is each question where they differ from what is saved now, in words, in the form's order", () => {
    const woman = saved({ "PS Imaging performed": "Mammogram", "PS Mammogram BI-RADS": "BI-RADS 2", "PS Biopsy status": "Not advised" });
    expect(texts(woman, aside({ ...density, ...birads4, ...mammogram, [uuid("PS Biopsy status")]: null }))).toEqual([
      ["PS Mammogram BI-RADS", "BI-RADS 4", "BI-RADS 2"],
      ["PS Breast density", "C · heterogeneously dense", ""],
      ["PS Biopsy status", "", "Not advised"],
    ]);
  });

  it("names the hospital, however it was kept", () => {
    const woman = womanWith({}, { assessment: made("assessment", "a", "2026-12-03T05:00:00.000Z", { "PS Institution": { "Mammography Centre": "JSS Hospital", District: "Mysuru" } }) });
    const at = (hospital: string) => asideRows(woman, "assessment", aside(given("assessment", "PS Institution", hospital))).map((r) => [r.mine, r.saved]);
    expect(at("h1")).toEqual([["Devanahalli MC", "JSS Hospital"]]);
    expect(at("JSS Hospital")).toEqual([]);
  });

  it("is, of files, those that are not on the form", () => {
    const file = "PS Left CC mammogram DICOM";
    const [a, b, c] = ["https://s3/a.dcm", "https://s3/b.dcm", "https://s3/c.dcm"];
    const woman = saved({ "PS Imaging performed": "Mammogram", [file]: [a, c] });
    expect(texts(woman, aside(given("imaging", file, [a, b])))).toEqual([[file, "1 file not attached", "2 files"]]);
    expect(texts(woman, aside(given("imaging", file, [a])))).toEqual([]);
  });

  it("says nothing of a value the form works out itself", () => {
    const woman = womanWith({}, { assessment: made("assessment", "a", "2026-12-03T05:00:00.000Z", { "PS Age years": 46 }) });
    expect(asideRows(woman, "assessment", aside(given("assessment", "PS Age years", 45)))).toEqual([]);
  });

  it("is everything when the form is gone from Avni", () => {
    expect(texts(womanWith({}), aside(birads4))).toEqual([["PS Mammogram BI-RADS", "BI-RADS 4", ""]]);
  });
});

describe("putting them back into the form", () => {
  it("sets those answers on the ones there now, clears what was cleared, and adds files to the files there", () => {
    const file = "PS Left CC mammogram DICOM";
    const woman = saved({ "PS Imaging performed": "Mammogram", "PS Mammogram BI-RADS": "BI-RADS 2", "PS Biopsy status": "Not advised", [file]: ["https://s3/a.dcm", "https://s3/c.dcm"] });
    const now = { ...mammogram, ...coded("imaging", "PS Mammogram BI-RADS", "BI-RADS 2"), ...coded("imaging", "PS Biopsy status", "Not advised"), ...given("imaging", file, ["https://s3/a.dcm", "https://s3/c.dcm"]) };
    const aside = { answers: { ...birads4, [uuid("PS Biopsy status")]: null, [uuid(file)]: ["https://s3/a.dcm", "https://s3/b.dcm"] }, savedAt: at } as Aside;
    const { answers, back, left } = withAside(woman, "imaging", now, aside);
    expect(answers).toEqual({
      ...mammogram,
      ...birads4,
      [uuid("PS Biopsy status")]: undefined,
      [uuid(file)]: ["https://s3/a.dcm", "https://s3/c.dcm", "https://s3/b.dcm"],
    });
    expect([back.length, left.length]).toEqual([3, 0]);
  });

  it("leaves out an answer whose question the form hides now, unless one of those going back opens it", () => {
    const advised = coded("imaging", "PS Biopsy status", "Advised – not yet done");
    const malignant = coded("imaging", "PS Biopsy result", "Malignant");
    const woman = saved({ "PS Imaging performed": "Mammogram", "PS Biopsy status": "Advised – not yet done" });
    const now = { ...mammogram, ...advised };
    const names = (rows: ReturnType<typeof asideRows>) => rows.map((r) => r.element.concept.name);
    const hidden = withAside(woman, "imaging", now, { answers: { ...birads4, ...malignant }, savedAt: at } as Aside);
    expect(hidden.answers).toEqual({ ...now, ...birads4 });
    expect([names(hidden.back), names(hidden.left)]).toEqual([["PS Mammogram BI-RADS"], ["PS Biopsy result"]]);
    const available = coded("imaging", "PS Biopsy status", "Result available");
    expect(withAside(woman, "imaging", now, { answers: { ...available, ...malignant }, savedAt: at } as Aside)).toMatchObject({ answers: { ...mammogram, ...available, ...malignant }, left: [] });
  });

  it("is said as it went", () => {
    const said = (back: number, left: number, more = {}) => putBackNote({ form: "imaging", update: false, back, left, ...more });
    expect(said(2, 0)).toEqual({ tone: "success", text: "Your answers are back in Imaging & reports. Check them, then submit it." });
    expect(said(2, 0, { update: true }).text).toBe("Your answers are back in Imaging & reports. Check them, then press Update.");
    expect(said(2, 1)).toEqual({
      tone: "warning",
      text: "Your answers are back in Imaging & reports, except those still listed above: the form does not ask for them now, because of another answer on it. Check the form, then submit it.",
    });
    expect(said(0, 1)).toEqual({
      tone: "warning",
      text: "Your answers are not back in Imaging & reports: the form does not ask for them now, because of another answer on it. Correct that answer first, then put yours back.",
    });
    expect(said(0, 0)).toEqual({ tone: "success", text: "Imaging & reports has the same answers as yours now, so nothing had to be put back." });
    expect(said(0, 0, { refused: true })).toEqual({ tone: "warning", text: "This browser could not take your answers back into the form. Type them in again." });
  });
});

describe("the line above them", () => {
  const by = (who: string | null | undefined): Aside => ({ answers: {}, savedAt: "2026-12-22T08:20:00", by: who });

  it("says which answers, and who saved the form before they were sent", () => {
    expect(asideNote("imaging", by("dr.two"), "dr.one")).toBe(
      "Your answers to Imaging & reports of 22 Dec 2026, 08:20 were not saved, because dr.two saved the form before they were sent. These differ from what is saved now:",
    );
    expect(asideNote("imaging", by("dr.one"), "dr.one")).toContain("because the form was saved under your own login, in another window or on another computer, before they were sent.");
    expect(asideNote("imaging", by(""), "dr.one")).toContain("because someone else saved the form before they were sent.");
    expect(asideNote("imaging", by(undefined), "dr.one")).toContain("because someone else saved the form before they were sent.");
    expect(asideNote("imaging", by(null), "dr.one")).toContain("because the form was discarded or deleted before they were sent.");
  });
});
