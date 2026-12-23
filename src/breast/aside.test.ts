import { describe, expect, it } from "vitest";
import type { Answers } from "@/forms/engine/answers";
import { coded, el, given, made, womanWith } from "./__fixtures__/womanCase";
import { memoryStorage } from "./__fixtures__/memoryStorage";
import { asideNote, asideRows, putBackNote, stillApart, withAside, type PutBack } from "./aside";
import { asideMarks, clearAsides, dropAside, loadAside, setAside, updateAside, type Aside } from "./asideStore";
import type { Draft, DraftScope } from "./drafts";

const me: DraftScope = { orgId: 1071, userUuid: "dr-a" };
const at = "2026-12-22T08:20:00.000Z";
const uuid = (name: string) => el("imaging", name).concept.uuid;
const copy = (answers: Answers, changed?: string[]): Draft => ({ answers, savedAt: at, basedOn: "v1", caseId: "P7BCS001", update: true, changed });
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

  // 23 Dec 2026: a colleague discarded a draft while its writer had it open, and only the writer's last answer was kept
  // for them. Then everything on it was, as theirs: the answers a colleague had thrown away went over those begun anew.
  it("come with what else was on the form, kept apart from them, when the form is gone, and alone when another stands there", () => {
    const [all, last] = [{ ...mammogram, ...birads4, ...density }, [uuid("PS Breast density")]];
    expect(kept(null, copy(all, last)).aside).toMatchObject({ answers: density, rest: { ...mammogram, ...birads4 }, by: null });
    const { answers, rest } = kept(savedBy("dr.two", "another"), copy(all, last)).aside;
    expect({ answers, rest }).toEqual({ answers: density, rest: undefined });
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
    expect(setAside(s, me, "s", "imaging", copy({ ...mammogram, ...birads2, ...density }, [densityOf]), null)).toMatchObject({ answers: { ...birads4, ...density }, rest: mammogram });
    const { answers, rest } = setAside(s, me, "s", "imaging", copy({ ...mammogram, ...density }, [birads]), null);
    expect({ answers, rest }).toEqual({ answers: { ...density, [birads]: null }, rest: mammogram });
  });

  // 23 Dec 2026: after two saves had crossed, the last one in Avni was the user's own, and their login got the blame.
  it("go on saying when, and because of whom, when the case is opened and they are set aside once more", () => {
    const s = memoryStorage();
    const [refused, later] = [copy({ ...birads4, ...density }, [uuid("PS Mammogram BI-RADS")]), "2026-12-22T09:00:00.000Z"];
    const first = setAside(s, me, "s", "imaging", refused, savedBy(""));
    expect(setAside(s, me, "s", "imaging", { ...refused, savedAt: later }, savedBy("dr.one"))).toEqual(first);
    expect(setAside(s, me, "s", "imaging", { ...copy(density), savedAt: later }, savedBy("dr.three"))).toMatchObject({ answers: { ...birads4, ...density }, by: "dr.three", savedAt: later });
    expect(setAside(s, me, "s", "imaging", refused, null).by).toBeNull();
  });

  it("leave nothing in the browser when there are none", () => {
    const { s } = keep(copy(birads4, []));
    expect(asideMarks(s, me).size).toBe(0);
  });

  // 23 Dec 2026: what one window made of its list took away what the other had just added to it.
  it("change in the browser as a page changes those it lists, and what was set aside since stays", () => {
    const [birads2, advised] = [coded("imaging", "PS Mammogram BI-RADS", "BI-RADS 2"), coded("imaging", "PS Biopsy status", "Advised – not yet done")];
    const s = memoryStorage();
    const now = () => loadAside(s, me, "s", "imaging");
    const listed = setAside(s, me, "s", "imaging", copy({ ...mammogram, ...birads4, ...density }, Object.keys({ ...birads4, ...density })), null);
    setAside(s, me, "s", "imaging", { ...copy({ ...birads2, ...advised }), savedAt: "2026-12-22T09:00:00.000Z" }, savedBy("dr.two"));
    updateAside(s, me, "s", "imaging", listed, { ...listed, answers: density as Aside["answers"] });
    expect(now()).toMatchObject({ answers: { ...birads2, ...density, ...advised }, rest: mammogram, by: "dr.two" });
    updateAside(s, me, "s", "imaging", listed, null);
    expect(now()?.answers).toEqual({ ...birads2, ...advised });
    expect(now()?.rest).toBeUndefined();
    updateAside(s, me, "s", "imaging", now()!, null);
    expect(asideMarks(s, me).size).toBe(0);
    updateAside(s, me, "s", "imaging", listed, listed); // dismissed in another window: it stays dismissed
    expect(asideMarks(s, me).size).toBe(0);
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

  // 23 Dec 2026: a hospital read from Avni is a name. It went back over the one filled in, and a name is never sent.
  it("names the hospital a discarded form had, unless the new one has it filled in or cannot take it", () => {
    const rest = (hospital: string): Aside => ({ answers: {}, rest: given("assessment", "PS Institution", hospital) as Aside["rest"], savedAt: at });
    const hospitals = ["Devanahalli MC", "JSS Hospital"].map((name, i) => ({ uuid: `h${i + 1}`, name, type: "Mammography Centre" }));
    const [one, two] = [womanWith({}), { ...womanWith({}), placesOf: () => hospitals }];
    expect(asideRows(two, "assessment", rest("JSS Hospital"))).toMatchObject([{ mine: "JSS Hospital", saved: "", value: "h2" }]);
    expect(asideRows(two, "assessment", rest("A hospital elsewhere"))).toEqual([]);
    expect(asideRows(one, "assessment", rest("Devanahalli MC"))).toEqual([]);
  });

  it("is, of what else was on a discarded form, what the form has no answer to now", () => {
    const woman = saved({ "PS Imaging performed": "Mammogram", "PS Mammogram BI-RADS": "BI-RADS 2" });
    const rest = { ...birads4, ...coded("imaging", "PS Biopsy status", "Not advised") } as Aside["rest"];
    expect(texts(woman, { ...aside(density), rest })).toEqual([
      ["PS Breast density", "C · heterogeneously dense", ""],
      ["PS Biopsy status", "Not advised", ""],
    ]);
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

describe("what goes on waiting", () => {
  const aside = (answers: Record<string, unknown>, rest?: Record<string, unknown>) => ({ answers, rest, savedAt: at, by: null }) as Aside;
  const file = "PS Left CC mammogram DICOM";

  // 23 Dec 2026: an answer that had been saved came back as "not saved" when a colleague corrected it a day later.
  it("is only what is listed: an answer that Avni holds by now has gone in, whatever becomes of it", () => {
    const woman = saved({ "PS Imaging performed": "Mammogram", "PS Mammogram BI-RADS": "BI-RADS 4", [file]: ["https://s3/a.dcm", "https://s3/c.dcm"] });
    const left = stillApart(woman, "imaging", aside({ ...birads4, ...density, ...given("imaging", file, ["https://s3/a.dcm", "https://s3/b.dcm"]) }), "dr.one");
    expect(left).toEqual({ ...aside(density), answers: { ...density, [uuid(file)]: ["https://s3/b.dcm"] } });
    expect(stillApart(woman, "imaging", aside(birads4), "dr.one")).toBeNull();
  });

  it("is not an answer the user has given again since, but a file that is still not on the form", () => {
    const woman = saved({ "PS Imaging performed": "Mammogram", "PS Mammogram BI-RADS": "BI-RADS 2", [file]: ["https://s3/a.dcm"] });
    const all = aside({ ...birads4, ...density, ...given("imaging", file, ["https://s3/b.dcm"]) });
    expect(stillApart(woman, "imaging", all, "dr.one", [uuid("PS Mammogram BI-RADS"), uuid(file)])?.answers).toEqual({ ...density, [uuid(file)]: ["https://s3/b.dcm"] });
  });

  it("is what else was on a discarded form for as long as no colleague has begun it anew", () => {
    const begunBy = (who?: string) => {
      const visit = made("imaging", "i", "2026-12-03T05:00:00.000Z", { "PS Imaging performed": "Mammogram" });
      return womanWith({}, { imaging: { ...visit, audit: { ...visit.audit, "Created by": who } } });
    };
    const all = aside(density, birads4);
    expect(stillApart(womanWith({}), "imaging", all, "dr.one")).toMatchObject({ answers: density, rest: birads4 });
    expect(stillApart(begunBy("dr.one"), "imaging", all, "dr.one")).toMatchObject({ answers: density, rest: birads4 });
    for (const other of ["dr.two", undefined]) {
      expect(stillApart(begunBy(other), "imaging", all, "dr.one")).toMatchObject({ answers: density, rest: undefined });
      expect(stillApart(begunBy(other), "imaging", aside({}, birads4), "dr.one")).toBeNull();
    }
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

  // 23 Dec 2026: an older BI-RADS took the place of one picked by hand since, and the newer one was nowhere.
  it("leaves the form an answer given again since, and adds a file to those given since", () => {
    const file = "PS Left CC mammogram DICOM";
    const woman = saved({ "PS Imaging performed": "Mammogram", "PS Mammogram BI-RADS": "BI-RADS 2", "PS Biopsy status": "Not advised" });
    const now = { ...mammogram, ...coded("imaging", "PS Mammogram BI-RADS", "BI-RADS 5"), ...given("imaging", file, ["https://s3/c.dcm"]) }; // the biopsy status was cleared
    const older = { ...birads4, ...density, ...coded("imaging", "PS Biopsy status", "Advised – not yet done"), ...given("imaging", file, ["https://s3/b.dcm"]) };
    const again = [uuid("PS Mammogram BI-RADS"), uuid("PS Biopsy status"), uuid(file)];
    const { answers, back, left, newer } = withAside(woman, "imaging", now, { answers: older, savedAt: at } as Aside, again);
    expect(answers).toEqual({ ...now, ...density, [uuid(file)]: ["https://s3/c.dcm", "https://s3/b.dcm"] });
    expect([back.length, left.length, newer.length]).toEqual([2, 0, 2]);
    // Given again the same, it is back.
    expect(withAside(woman, "imaging", { ...mammogram, ...birads4 }, { answers: birads4, savedAt: at } as Aside, Object.keys(birads4))).toMatchObject({ back: [{}], newer: [] });
  });

  it("fills in what else was on a discarded form where nothing has been entered since", () => {
    const birads2 = coded("imaging", "PS Mammogram BI-RADS", "BI-RADS 2");
    const { answers, back, newer } = withAside(womanWith({}), "imaging", { ...mammogram, ...birads2 }, { answers: {}, rest: { ...birads4, ...density }, savedAt: at } as Aside);
    expect(answers).toEqual({ ...mammogram, ...birads2, ...density });
    expect([back.length, newer.length]).toEqual([1, 1]);
  });

  it("gives the form the hospital it can send, however it was kept", () => {
    const { answers } = withAside(womanWith({}), "assessment", {}, { answers: given("assessment", "PS Institution", "Devanahalli MC"), savedAt: at } as Aside);
    expect(answers).toEqual({});
    const two = { ...womanWith({}), placesOf: () => ["Devanahalli MC", "JSS Hospital"].map((name, i) => ({ uuid: `h${i + 1}`, name, type: "Mammography Centre" })) };
    expect(withAside(two, "assessment", {}, { answers: given("assessment", "PS Institution", "JSS Hospital"), savedAt: at } as Aside).answers).toEqual(given("assessment", "PS Institution", "h2"));
  });

  it("is said as it went", () => {
    const said = (back: number, left: number, more: Partial<PutBack> = {}) => putBackNote({ form: "imaging", update: false, back, left, newer: 0, ...more });
    expect(said(2, 0)).toEqual({ tone: "success", text: "Your answers are back in Imaging & reports. Check them, then submit it." });
    expect(said(2, 0, { update: true }).text).toBe("Your answers are back in Imaging & reports. Check them, then press Update.");
    expect(said(2, 1)).toEqual({
      tone: "warning",
      text: "Your answers are back in Imaging & reports, except those still listed above: the form does not ask for them now, because of another answer on it or a corrected screening. Check the form, then submit it.",
    });
    expect(said(0, 1)).toEqual({
      tone: "warning",
      text: "Your answers are not back in Imaging & reports: the form does not ask for them now. If another answer on it hides them, correct that one first, then put yours back. If the screening was corrected, they no longer apply.",
    });
    expect(said(0, 0)).toEqual({ tone: "success", text: "Imaging & reports has the same answers as yours now, so nothing had to be put back." });
    expect(said(0, 0, { refused: true })).toEqual({ tone: "warning", text: "This browser could not take your answers back into the form. Type them in again." });
    expect(said(1, 0, { newer: 1 }).text).toBe("Your answers are back in Imaging & reports. Where you had answered again since, the newer answer stays. Check them, then submit it.");
    expect(said(0, 0, { newer: 2 })).toEqual({ tone: "success", text: "You have answered these again since, so your newer answers stay in Imaging & reports." });
    expect(said(2, 0, { whole: true }).text).toBe("The answers are back in Imaging & reports. Check them, then submit it.");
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

  it("does not call everything that was on a discarded form the user's", () => {
    expect(asideNote("imaging", { ...by(null), rest: birads4 } as Aside, "dr.one")).toBe(
      "Imaging & reports was discarded or deleted before your last answers (22 Dec 2026, 08:20) were sent. This is what was on it, whoever entered it, with your last answers:",
    );
  });
});
