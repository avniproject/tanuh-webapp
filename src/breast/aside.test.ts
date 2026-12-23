import { describe, expect, it } from "vitest";
import type { Answers } from "@/forms/engine/answers";
import { coded, el, forms, given, made, womanWith } from "./__fixtures__/womanCase";
import { memoryStorage } from "./__fixtures__/memoryStorage";
import { asideNote, asideRows, putBackNote, stillApart, withAside, type PutBack } from "./aside";
import { asideMarks, clearAsides, dropAside, isApart, loadAside, saveAside, setAside, updateAside, type Aside } from "./asideStore";
import type { Draft, DraftScope } from "./drafts";

const me: DraftScope = { orgId: 1071, userUuid: "dr-a" };
const at = "2026-12-22T08:20:00.000Z";
const uuid = (name: string) => el("imaging", name).concept.uuid;
const copy = (answers: Answers, changed?: string[]): Draft => ({ answers, savedAt: at, basedOn: "v1", visit: "i", caseId: "P7BCS001", update: true, changed });
const birads4 = coded("imaging", "PS Mammogram BI-RADS", "BI-RADS 4");
const density = coded("imaging", "PS Breast density", "C · heterogeneously dense");
const mammogram = coded("imaging", "PS Imaging performed", "Mammogram");
const REPORT = "PS Mammogram report";
const reports = (...names: string[]) => given("imaging", REPORT, names.map((name) => `https://s3/${name}.pdf`));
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
  const added = (...names: string[]) => copy(reports(...names), [uuid(REPORT)]);

  it("are those that were changed, a cleared one among them, and not the rest of the form", () => {
    const { aside } = keep(copy({ ...mammogram, ...birads4 }, [uuid("PS Mammogram BI-RADS"), uuid("PS Breast density")]));
    expect(aside).toEqual({ answers: { ...birads4, [uuid("PS Breast density")]: null }, savedAt: at, caseId: "P7BCS001", by: "dr.two" });
  });

  // 23 Dec 2026: a colleague discarded a draft while its writer had it open, and only the writer's last answer was kept
  // for them. Then everything on it was, as theirs: the answers a colleague had thrown away went over those begun anew.
  // And when it was begun anew before the save, again only the last one was, and nothing on the page named the others.
  it("come with what else was on the form, kept apart from them, when it is gone, also when another has taken its place", () => {
    const form = copy({ ...mammogram, ...birads4, ...density }, [uuid("PS Breast density")]);
    const all = { answers: density, rest: { ...mammogram, ...birads4 }, by: null };
    expect(kept(null, form).aside).toEqual({ ...all, savedAt: at, caseId: "P7BCS001" });
    const other = savedBy("dr.three", "another");
    const begun = { ...other, audit: { ...other.audit, "Created by": "dr.two" } };
    expect(kept(begun, form).aside).toMatchObject({ ...all, anew: "dr.two" });
    // A draft that dr.two had discarded, filled in since: whoever did that has begun it again.
    expect(kept({ ...begun, "External ID": "discarded-another" }, form).aside).toMatchObject({ ...all, anew: "dr.three" });
    expect(keep(form).aside).toEqual({ answers: density, savedAt: at, caseId: "P7BCS001", by: "dr.two" });
    // Which visit a copy was of was not noted before.
    expect(kept(savedBy("dr.two", "another"), { ...form, visit: undefined }).aside).toEqual(keep(form).aside);
  });

  it("come with it also when another takes the form's place after the save was refused, and once only", () => {
    const s = memoryStorage();
    const form = copy({ ...mammogram, ...density }, [uuid("PS Breast density")]);
    setAside(s, me, "s", "imaging", form, savedBy("dr.two"));
    const opened = setAside(s, me, "s", "imaging", form, savedBy("dr.two", "another"));
    expect(opened).toMatchObject({ answers: density, rest: mammogram, by: null, anew: "" });
    expect(setAside(s, me, "s", "imaging", form, savedBy("dr.three", "another"))).toEqual(opened);
  });

  // 23 Dec 2026: the page called them "Your answer", and its button put an older BI-RADS over a colleague's newer one.
  it("are all answers given, in a copy kept before the changed ones were noted, and are not called the user's then", () => {
    const old = copy({ ...mammogram, ...birads4, ...given("imaging", "PS Breast density", "") });
    expect(keep(old).aside).toMatchObject({ answers: { ...mammogram, ...birads4 }, mixed: true });
    expect(keep(old, { ...copy(density, [uuid("PS Breast density")]), savedAt: "2026-12-23T08:20:00.000Z" }).aside).toMatchObject({ answers: { ...mammogram, ...birads4, ...density }, mixed: true });
    expect(keep(copy(birads4, [uuid("PS Mammogram BI-RADS")])).aside.mixed).toBeUndefined();
  });

  it("add to those set aside before, the later answer to a question taking the place of the earlier", () => {
    const [first, second] = [copy({ ...birads4, ...density }, Object.keys({ ...birads4, ...density })), copy(coded("imaging", "PS Mammogram BI-RADS", "BI-RADS 2"), [uuid("PS Mammogram BI-RADS")])];
    expect(keep(first, { ...second, savedAt: "2026-12-22T09:00:00.000Z" }).aside).toMatchObject({
      answers: { ...coded("imaging", "PS Mammogram BI-RADS", "BI-RADS 2"), ...density },
      savedAt: "2026-12-22T09:00:00.000Z",
    });
  });

  // Found in a test on 23 Dec 2026: a form was refused, and refused again with one more report on it. The second report
  // took the place of the first in the list, and the first was neither there nor on the form.
  it("keep the files among them when more are set aside to the same question", () => {
    expect(keep(added("saved", "a"), added("saved", "b")).aside.answers).toEqual(reports("saved", "a", "b"));
    expect(keep(added("a"), copy({}, [uuid(REPORT)])).aside.answers).toEqual(reports("a")); // the last one on the form was taken off
    const { s } = kept(null, copy({ ...reports("old"), ...density }, [uuid("PS Breast density")]));
    const { answers, rest } = setAside(s, me, "s", "imaging", added("b"), savedBy("dr.two"));
    expect({ answers, rest }).toEqual({ answers: { ...density, ...reports("b") }, rest: reports("old") }); // what was on a form that is gone may still go back
  });

  // 23 Dec 2026: a report on a discarded form was called the user's own once they had added one beside it, and went on the
  // form that a colleague had begun in its place.
  describe("are, of files on a form that is gone, only those that the user had added to it", () => {
    /** A form that had two reports, of which these are left, or that has these added. */
    const form = (...names: string[]): Draft => ({ ...copy({ ...density, ...reports(...names) }, [uuid(REPORT)]), had: reports("old", "older") as Draft["had"] });

    it("beside those that were there, which count to what else was on it", () => {
      expect(kept(null, form("old", "b")).aside).toMatchObject({ answers: reports("b"), rest: { ...density, ...reports("old") } });
      const { answers, rest } = kept(null, form("old")).aside; // one taken off, and none added
      expect({ answers, rest }).toEqual({ answers: {}, rest: { ...density, ...reports("old") } });
      expect(kept(null, form()).aside).toMatchObject({ answers: { [uuid(REPORT)]: [] }, rest: density });
      expect(keep(form("old", "b")).aside.answers).toEqual(reports("old", "b")); // on the same form a colleague may just have taken one off
    });

    it("whenever they were added, and whoever has begun the form again", () => {
      for (const [visit, instead] of [[undefined, "another"], ["i", "another"], ["i", "i"]]) {
        const { s } = kept(null, form("old"));
        const { answers, rest } = setAside(s, me, "s", "imaging", { ...added("b"), visit }, savedBy("dr.two", instead));
        expect({ answers, rest }).toEqual({ answers: reports("b"), rest: { ...density, ...reports("old") } });
      }
    });

    it("also when they were listed together before, while the form was still there", () => {
      const { s } = keep(form("old", "b"));
      expect(setAside(s, me, "s", "imaging", form("old", "b"), null)).toMatchObject({ answers: reports("b"), rest: { ...density, ...reports("old") } });
    });

    it("and not one that is taken off that form again", () => {
      const { s } = kept(null, form("old", "b"));
      const just = { question: uuid(REPORT), before: reports("old", "b")[uuid(REPORT)] };
      expect(setAside(s, me, "s", "imaging", form("b"), null, just)).toMatchObject({ answers: reports("b"), rest: density });
    });

    it("and a copy with all of these changes nothing but what is set aside", () => {
      const { aside } = kept(null, form("old", "b"));
      expect([form("old", "b"), form("old", "b", "c")].map((c) => isApart(c, aside))).toEqual([true, false]);
    });
  });

  it("are all that the copy of a refused form has, also when there are files among them from before", () => {
    const { aside } = keep(added("a"), added("b"));
    expect([added("b"), added("b", "c"), copy({}, [uuid(REPORT)])].map((c) => isApart(c, aside))).toEqual([true, false, true]);
    expect(isApart(copy(birads4, Object.keys(birads4)), keep(copy(density, Object.keys(density))).aside)).toBe(false);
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

  // 23 Dec 2026: a report that was left out came back with the next one, and both went on the form.
  it("lose each file that the page lists no more, also when others have joined it since", () => {
    const s = memoryStorage();
    const now = () => loadAside(s, me, "s", "imaging");
    const first = setAside(s, me, "s", "imaging", added("a", "b"), savedBy("dr.two"));
    setAside(s, me, "s", "imaging", added("c"), savedBy("dr.two"));
    updateAside(s, me, "s", "imaging", first, { ...first, answers: reports("b") as Aside["answers"] });
    expect(now()?.answers).toEqual(reports("b", "c"));
    updateAside(s, me, "s", "imaging", first, null);
    expect(now()?.answers).toEqual(reports("c"));
    dropAside(s, me, "s", "imaging");
    // One that was on a discarded form, and is listed apart from the user's own until those join it.
    const gone = setAside(s, me, "s", "imaging", copy({ ...reports("old"), ...density }, [uuid("PS Breast density")]), null);
    setAside(s, me, "s", "imaging", added("c"), savedBy("dr.two"));
    updateAside(s, me, "s", "imaging", gone, null);
    expect([now()?.answers, now()?.rest]).toEqual([reports("c"), undefined]);
  });

  it("are what signing out and the list speak of, and not what is only there to be read", () => {
    const s = memoryStorage();
    const listed = setAside(s, me, "s", "imaging", copy({ ...mammogram, ...density }, [uuid("PS Breast density")]), null);
    const marks = (to: Aside) => {
      saveAside(s, me, "s", "imaging", listed);
      updateAside(s, me, "s", "imaging", listed, to);
      return asideMarks(s, me).size;
    };
    expect(marks({ ...listed, answers: {} })).toBe(1); // the form is gone, and it may all go back
    expect(marks({ ...listed, anew: "dr.two" })).toBe(1);
    expect(marks({ ...listed, answers: {}, anew: "" })).toBe(0);
    expect(loadAside(s, me, "s", "imaging")).toMatchObject({ answers: {}, rest: mammogram, anew: "" });
    clearAsides(s, me);
    expect(loadAside(s, me, "s", "imaging")).toBeNull();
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

  // 23 Dec 2026: a colleague discarded the draft and began it anew, and what else its writer had saved on it was named nowhere.
  it("is, of what else was on a form that somebody else has begun again, all that differs, to be read only", () => {
    const woman = saved({ "PS Imaging performed": "Mammogram", "PS Mammogram BI-RADS": "BI-RADS 2" });
    const rest = { ...mammogram, ...birads4, ...coded("imaging", "PS Biopsy status", "Not advised") } as Aside["rest"];
    expect(asideRows(woman, "imaging", { ...aside(density), rest, anew: "dr.two" }).map((r) => [r.element.concept.name, r.mine, r.saved, r.reading])).toEqual([
      ["PS Mammogram BI-RADS", "BI-RADS 4", "BI-RADS 2", true],
      ["PS Breast density", "C · heterogeneously dense", "", undefined],
      ["PS Biopsy status", "Not advised", "", true],
    ]);
    // It goes nowhere, so a hospital the form cannot take is named too.
    const elsewhere = given("assessment", "PS Institution", "A hospital elsewhere") as Aside["rest"];
    expect(asideRows(womanWith({}), "assessment", { ...aside({}), rest: elsewhere, anew: "" })).toMatchObject([{ mine: "A hospital elsewhere", reading: true }]);
  });

  it("is, of files, those that are not on the form", () => {
    const file = "PS Left CC mammogram DICOM";
    const [a, b, c] = ["https://s3/a.dcm", "https://s3/b.dcm", "https://s3/c.dcm"];
    const woman = saved({ "PS Imaging performed": "Mammogram", [file]: [a, c] });
    expect(texts(woman, aside(given("imaging", file, [a, b])))).toEqual([[file, "1 file not attached", "2 files"]]);
    expect(texts(woman, aside(given("imaging", file, [a])))).toEqual([]);
  });

  it("is each file of a discarded form that is not on the new one, whatever was added there since", () => {
    const woman = saved({ "PS Imaging performed": "Mammogram", [REPORT]: ["https://s3/new.pdf"] });
    expect(texts(woman, { ...aside({}), rest: reports("old", "new") as Aside["rest"] })).toEqual([[REPORT, "1 file not attached", "1 file"]]);
  });

  it("is the user's own files with those of a discarded form, and apart from them once somebody else has begun it again", () => {
    const woman = saved({ "PS Imaging performed": "Mammogram" });
    const both = { ...aside(reports("b")), rest: reports("old") as Aside["rest"] };
    const listed = (of: Aside) => asideRows(woman, "imaging", of).map((r) => [r.mine, r.value, r.reading]);
    expect(listed(both)).toEqual([["2 files not attached", reports("old", "b")[uuid(REPORT)], undefined]]);
    expect(listed({ ...both, anew: "dr.two" })).toEqual([
      ["1 file not attached", reports("b")[uuid(REPORT)], undefined],
      ["1 file not attached", reports("old")[uuid(REPORT)], true],
    ]);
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

  it("is each file where it was, the user's own or what else was on a discarded form", () => {
    const both = aside(reports("b"), reports("old"));
    expect(stillApart(womanWith({}), "imaging", both, "dr.one")).toEqual(both);
    expect(stillApart(saved({ [REPORT]: ["https://s3/b.pdf"] }), "imaging", { ...both, anew: "dr.two" }, "dr.one")).toEqual({ ...both, answers: {}, anew: "" });
  });

  it("is what else was on a discarded form, too, only to be read once a colleague has begun it anew", () => {
    const begunBy = (who?: string, over: Partial<ReturnType<typeof made>> = {}) => {
      const visit = made("imaging", "i", "2026-12-03T05:00:00.000Z", { "PS Imaging performed": "Mammogram" });
      return womanWith({}, { imaging: { ...visit, audit: { ...visit.audit, "Created by": who }, ...over } });
    };
    const all = aside(density, birads4);
    expect(stillApart(womanWith({}), "imaging", all, "dr.one")).toEqual(all);
    expect(stillApart(begunBy("dr.one"), "imaging", all, "dr.one")).toEqual(all);
    for (const [other, anew] of [["dr.two", "dr.two"], [undefined, ""]]) {
      expect(stillApart(begunBy(other), "imaging", all, "dr.one")).toEqual({ ...all, anew });
      expect(stillApart(begunBy(other), "imaging", aside({}, birads4), "dr.one")).toEqual({ ...aside({}, birads4), anew });
      expect(stillApart(begunBy(other), "imaging", aside(density), "dr.one")).toEqual(aside(density));
      // Answered again on the new form, it is not looked for any more.
      expect(stillApart(begunBy(other), "imaging", all, "dr.one", [uuid("PS Mammogram BI-RADS")])?.rest).toBeUndefined();
    }
    expect(stillApart(womanWith({}), "imaging", { ...all, anew: "dr.two" }, "dr.one")).toEqual(all); // that one was discarded, too
    // Begun under the user's own login, but elsewhere: noted when the answers were set aside (asideStore.ts, setAside).
    expect(stillApart(begunBy("dr.one"), "imaging", { ...all, anew: "dr.one" }, "dr.one")).toEqual({ ...all, anew: "dr.one" });
    // The user's own draft, discarded and filled in on the phone since.
    const filledIn = { "External ID": "discarded-i", audit: { "Created by": "dr.one", "Last modified by": "bcs.phone" } };
    expect(stillApart(begunBy("dr.one", filledIn), "imaging", all, "dr.one")).toEqual({ ...all, anew: "bcs.phone" });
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

  // 23 Dec 2026: an ethnicity sub-category that is not offered under the ethnicity a colleague had corrected took theirs
  // off the form and went in nowhere, and the page said "Your answers are back".
  it("leaves out a choice the form does not offer now, and what is there stays", () => {
    const [ethnicity, state] = [el("assessment", "PS Ethnicity"), el("assessment", "PS State lived most of life")];
    const [aryans, delhi] = [coded("assessment", "PS Ethnicity", "Aryans"), coded("assessment", "PS State lived most of life", "Delhi")];
    const now = { ...coded("assessment", "PS Ethnicity", "Dravidian"), ...coded("assessment", "PS State lived most of life", "Tripura") };
    // As the sub-category's rule goes on UAT.
    const rule = `({params, imports}) => {
      const offered = params.entity.getObservationValue("${ethnicity.concept.uuid}") === "${Object.values(aryans)[0]}";
      const skipped = offered ? [] : [params.formElement.getAnswerWithConceptUuid("${Object.values(delhi)[0]}")];
      return new imports.rulesConfig.FormElementStatus(params.formElement.uuid, true, null, skipped, []);
    }`;
    const pages = forms.assessment.pages.map((p) => ({ ...p, elements: p.elements.map((e) => (e.uuid === state.uuid ? { ...e, rule } : e)) }));
    const saved = made("assessment", "a", "2026-12-03T05:00:00.000Z", { "PS Ethnicity": "Dravidian", "PS State lived most of life": "Tripura" });
    const woman = { ...womanWith({}, { assessment: saved }), forms: { ...forms, assessment: { ...forms.assessment, pages } } };
    const putBack = (answers: Answers) => withAside(woman, "assessment", now, { answers, savedAt: at } as Aside);
    expect(putBack(delhi)).toMatchObject({ answers: now, back: [], left: [{ mine: "Delhi", saved: "Tripura" }] });
    expect(putBack({ ...aryans, ...delhi })).toMatchObject({ answers: { ...aryans, ...delhi }, back: [{}, {}], left: [] });
  });

  it("leaves out what is only there to be read, and hands it back", () => {
    const woman = saved({ "PS Imaging performed": "Mammogram" });
    const { answers, back, left, newer, reading } = withAside(woman, "imaging", mammogram, { answers: density, rest: birads4, anew: "dr.two", savedAt: at } as Aside);
    expect(answers).toEqual({ ...mammogram, ...density });
    expect([back.length, left.length, newer.length]).toEqual([1, 0, 0]);
    expect(reading).toMatchObject([{ mine: "BI-RADS 4", reading: true }]);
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

  // Found in a test on 23 Dec 2026: BI-RADS 3 went over a BI-RADS 5 saved while the list still showed 4 as saved now.
  it("leaves out an answer in whose place another one was saved since the page showed them, but not a file", () => {
    const file = "PS Left CC mammogram DICOM";
    const now = { "PS Imaging performed": "Mammogram", "PS Biopsy status": "Not advised", [file]: ["https://s3/a.dcm"] };
    const seen = saved({ ...now, "PS Mammogram BI-RADS": "BI-RADS 2", [file]: undefined });
    const woman = saved({ ...now, "PS Mammogram BI-RADS": "BI-RADS 5" });
    const theirs = { ...mammogram, ...coded("imaging", "PS Mammogram BI-RADS", "BI-RADS 5"), ...coded("imaging", "PS Biopsy status", "Not advised"), ...given("imaging", file, ["https://s3/a.dcm"]) };
    const aside = { answers: { ...birads4, [uuid("PS Biopsy status")]: null, [uuid(file)]: ["https://s3/b.dcm"] }, savedAt: at } as Aside;
    const { answers, back, since } = withAside(woman, "imaging", theirs, aside, [], seen);
    expect(answers).toEqual({ ...theirs, [uuid("PS Biopsy status")]: undefined, [uuid(file)]: ["https://s3/a.dcm", "https://s3/b.dcm"] });
    expect(back.map((row) => row.element.concept.name).sort()).toEqual(["PS Biopsy status", file].sort());
    expect(since).toMatchObject([{ mine: "BI-RADS 4", saved: "BI-RADS 5" }]);
    expect(withAside(woman, "imaging", theirs, aside, [], woman).since).toEqual([]);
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
      text: "Your answers are back in Imaging & reports, except those still listed above: the form no longer asks for them or offers that choice, because of another answer on it or a corrected screening. Check the form, then submit it.",
    });
    expect(said(0, 1)).toEqual({
      tone: "warning",
      text: "Your answers are not back in Imaging & reports: the form no longer asks for them or offers that choice. If that comes from another answer on it, correct that one first, then put yours back. If the screening was corrected, they no longer apply.",
    });
    expect(said(0, 0)).toEqual({ tone: "success", text: "Imaging & reports has the same answers as yours now, so nothing had to be put back." });
    expect(said(0, 0, { refused: true })).toEqual({ tone: "warning", text: "This browser could not take your answers back into the form. Type them in again." });
    expect(said(1, 0, { newer: 1 }).text).toBe("Your answers are back in Imaging & reports. Where you had answered again since, the newer answer stays. Check them, then submit it.");
    expect(said(0, 0, { newer: 2 })).toEqual({ tone: "success", text: "You have answered these again since, so your newer answers stay in Imaging & reports." });
    expect(said(2, 0, { whole: true }).text).toBe("The answers are back in Imaging & reports. Check them, then submit it.");
  });

  it("is said to have waited where another answer was saved since the list came up", () => {
    const said = (back: number, more: Partial<PutBack>) => putBackNote({ form: "clinician", update: true, back, left: 0, newer: 0, ...more });
    const one = "Somebody has saved another answer to one question since the list came up, so that one stays listed above. Look at what is saved there now, then put yours back if it still holds.";
    expect(said(0, { since: 1 })).toEqual({ tone: "warning", text: `Nothing was put back in Clinician review yet. ${one}` });
    expect(said(2, { since: 1 })).toEqual({ tone: "warning", text: `Your answers are back in Clinician review. Check them, then press Update. ${one}` });
    expect(said(1, { since: 2 }).text).toContain("another answer to 2 questions since the list came up, so those stay listed above. Look at what is saved there now, then put yours back if they still hold.");
    const reading = "What else was on the old form was not put back, because dr.two has begun this one again: it stays listed above, for reading only.";
    expect(said(0, { since: 1, anew: "dr.two" })).toEqual({ tone: "warning", text: `Nothing was put back in Clinician review yet. ${one} ${reading}` });
  });

  // 23 Dec 2026: one of thirty listed answers went back, as a colleague had begun the form again in the meantime, and the
  // page said "Your answers are back".
  it("is said to have left out what else was on the old form, when somebody else has begun it again", () => {
    const said = (back: number, more: Partial<PutBack> = {}) => putBackNote({ form: "imaging", update: false, back, left: 0, newer: 0, anew: "dr.two", ...more });
    const stays = "What else was on the old form was not put back, because dr.two has begun this one again: it stays listed above, for reading only.";
    expect(said(1)).toEqual({ tone: "warning", text: `Your last answers are back in Imaging & reports. Check them, then submit it. ${stays}` });
    expect(said(0, { newer: 1 })).toEqual({ tone: "warning", text: `You have answered these again since, so your newer answers stay in Imaging & reports. ${stays}` });
    expect(said(0)).toEqual({
      tone: "warning",
      text: "Nothing was put back in Imaging & reports, because dr.two has begun it again. What was on the old form stays listed above, for reading only.",
    });
    expect(said(0, { anew: "" }).text).toContain("because someone else has begun it again.");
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

  it("does not call all of them the user's when the browser had not noted which ones were", () => {
    expect(asideNote("imaging", { ...by("dr.two"), mixed: true }, "dr.one")).toBe(
      "Your last answers to Imaging & reports (22 Dec 2026, 08:20) were not saved, because dr.two saved the form before they were sent. This is all that was on your form and differs from what is saved now, whoever entered it:",
    );
  });

  it("does not call everything that was on a discarded form the user's", () => {
    expect(asideNote("imaging", { ...by(null), rest: birads4 } as Aside, "dr.one")).toBe(
      "Imaging & reports was discarded or deleted before your last answers (22 Dec 2026, 08:20) were sent. This is what was on it, whoever entered it, with your last answers:",
    );
  });

  it("says that somebody else has begun the form again, and that the rest is there to be read only", () => {
    const note = (answers: Answers, anew = "dr.two") => asideNote("imaging", { ...by(null), answers, rest: birads4, anew } as Aside, "dr.one");
    expect(note(density)).toBe(
      "The Imaging & reports you were filling in was replaced by another one, begun by dr.two, so your last answers (22 Dec 2026, 08:20) were not saved. What else was on the old form is listed below them, for reading only:",
    );
    expect(note({})).toBe("The Imaging & reports you were filling in was replaced by another one, begun by dr.two. This was on the old form, whoever entered it, for reading only:");
    expect(note({}, "")).toContain("replaced by another one, begun by someone else.");
    expect(note(density, "dr.one")).toContain("replaced by another one, begun under your own login, in another window or on another computer, so your last answers");
  });
});
