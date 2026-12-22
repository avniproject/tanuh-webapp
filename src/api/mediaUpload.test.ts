import axios from "axios";
import { SignInEnded } from "@/auth/signInEnded";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import {
  FetchFailed,
  MAX_UPLOAD_BYTES,
  UploadCancelled,
  UploadRefused,
  UploadStalled,
  WrongType,
  WrongZone,
  extensionOf,
  fetchStoredFile,
  openErrorMessage,
  storedFileName,
  storedUrl,
  uidSecret,
  uploadErrorMessage,
  uploadFile,
  uploadRefusal,
  uploadsEnabled,
} from "./mediaUpload";
import { uploadsGoing } from "./uploadsGoing";

describe("uploadRefusal", () => {
  it("refuses a file over 100 MB and an empty one, whatever it is called", () => {
    expect(uploadRefusal({ name: "a.dcm", size: MAX_UPLOAD_BYTES })).toBeNull();
    expect(uploadRefusal({ name: "IM000001", size: 38_200_000 })).toBeNull(); // what it is, is read from its content
    expect(uploadRefusal({ name: "a.dcm", size: MAX_UPLOAD_BYTES + 1 })).toMatch(/100 MB/);
    expect(uploadRefusal({ name: "a.dcm", size: 0 })).toMatch(/empty/);
  });
});

describe("storedFileName", () => {
  it("keeps the extension and drops the rest of the original name", () => {
    const name = storedFileName("Lakshmi_N_JSS0038_L_CC.dcm", "11111111-2222-3333-4444-555555555555");
    expect(name).toBe("11111111-2222-3333-4444-555555555555.dcm");
    expect(name).not.toMatch(/Lakshmi|JSS0038/);
  });

  it("lower-cases the extension", () => {
    expect(storedFileName("REPORT.PDF", "id")).toBe("id.pdf");
    expect(extensionOf("a.b.JPeG")).toBe("jpeg");
  });
});

describe("storedUrl", () => {
  it("cuts the signature off the upload link", () => {
    expect(storedUrl("https://bucket.s3.ap-south-1.amazonaws.com/org/abc.dcm?X-Amz-Signature=zz&X-Amz-Expires=600")).toBe(
      "https://bucket.s3.ap-south-1.amazonaws.com/org/abc.dcm",
    );
    expect(storedUrl("https://bucket/org/abc.dcm")).toBe("https://bucket/org/abc.dcm");
  });
});

describe("uploadsEnabled", () => {
  it("is on unless the site sets the switch to false", () => {
    expect(uploadsEnabled(undefined)).toBe(true);
    expect(uploadsEnabled("")).toBe(true);
    expect(uploadsEnabled("true")).toBe(true);
    expect(uploadsEnabled("false")).toBe(false);
    expect(uploadsEnabled(" FALSE ")).toBe(false);
  });
});

// ---- Sending a file: what leaves the computer, and how a failure is reported ----

const sent = vi.hoisted(() => ({
  body: null as Blob | null,
  url: "",
  contentType: "" as string | undefined,
  put: null as null | ((cfg: { signal?: AbortSignal; onUploadProgress?: (e: { loaded: number; total?: number }) => void }) => Promise<unknown>),
  /** What the server's signing call and storage's GET do, when a test sets them. */
  sign: null as null | (() => Promise<unknown>),
  get: null as null | (() => Promise<unknown>),
}));
vi.mock("@/auth/httpClient", () => ({
  http: {
    get: vi.fn(async (url: string) =>
      url === "/media/signedUrl" && sent.sign ? sent.sign() : { data: `https://bucket.example/org/${url.split("/").pop()}?X-Amz-Signature=s` },
    ),
  },
}));
vi.mock("axios", async (original) => {
  const real = (await original()) as { default: typeof import("axios").default };
  return {
    default: {
      ...real.default,
      isAxiosError: real.default.isAxiosError,
      isCancel: real.default.isCancel,
      put: vi.fn(async (url: string, body: Blob, cfg: { headers: Record<string, string>; signal?: AbortSignal; onUploadProgress?: (e: { loaded: number; total?: number }) => void }) => {
        sent.url = url;
        sent.body = body;
        sent.contentType = cfg.headers["Content-Type"];
        return sent.put ? sent.put(cfg) : { status: 200 };
      }),
      get: vi.fn(async () => (sent.get ? sent.get() : { data: new ArrayBuffer(4) })),
    },
  };
});

const dicomBytes = (name: string): Uint8Array<ArrayBuffer> => {
  const ascii = (s: string) => Uint8Array.from(s, (c) => c.charCodeAt(0));
  const u16 = (n: number) => Uint8Array.of(n & 255, n >> 8);
  const u32 = (n: number) => Uint8Array.of(n & 255, (n >> 8) & 255, (n >> 16) & 255, (n >>> 24) & 255);
  const parts = [
    new Uint8Array(128),
    ascii("DICM"),
    u16(2), u16(0x10), ascii("UI"), u16(18), ascii("1.2.840.10008.1.2\0"),
    u16(0x10), u16(0x10), u32(name.length), ascii(name),
    u16(0x7fe0), u16(0x10), u32(4), Uint8Array.of(1, 2, 3, 4),
  ];
  const out = new Uint8Array(parts.reduce((n, p) => n + p.length, 0));
  let at = 0;
  for (const p of parts) {
    out.set(p, at);
    at += p.length;
  }
  return out;
};
const textOf = async (blob: Blob | null) => new TextDecoder("latin1").decode(new Uint8Array(await blob!.arrayBuffer()));
const JPG = Uint8Array.of(0xff, 0xd8, 0xff, 0xe0, 0, 16, 0x4a, 0x46, 0x49, 0x46);
const PNG = Uint8Array.of(0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a, 0, 0, 0, 13);
const axiosError = (status?: number) =>
  Object.assign(new axios.AxiosError("x"), status ? { response: { status, data: "", headers: {}, statusText: "", config: {} } } : {});

describe("uploadFile", () => {
  beforeEach(() => {
    sent.body = null;
    sent.put = null;
  });
  afterEach(() => vi.useRealTimers());

  it("takes a DICOM file in a mammogram zone whatever it is called, by its content", async () => {
    for (const name of ["IM000001", "1.2.392.200036.9125.4", "MG_L_CC.jpg", "MG_L_CC.DCM"]) {
      sent.body = null;
      const { link } = await uploadFile(new File([dicomBytes("SHARMA^LAKSHMI")], name), { kind: "dicom" });
      expect(await textOf(sent.body)).not.toContain("LAKSHMI");
      expect(link).toMatch(/\.dcm$/);
    }
  });

  it("refuses what is not DICOM in a mammogram zone, and sends nothing", async () => {
    const file = new File(["%PDF-1.4 not a mammogram"], "MG_L_CC.dcm");
    await expect(uploadFile(file, { kind: "dicom" })).rejects.toBeInstanceOf(WrongType);
    expect(sent.body).toBeNull();
  });

  it("stores a picture by what it is, not by what it is called", async () => {
    const { link } = await uploadFile(new File([JPG], "scan.png"), { kind: "document" });
    expect(link).toMatch(/\.jpg$/);
    expect(sent.contentType).toBe("image/jpeg");
    const png = await uploadFile(new File([PNG], "usg"), { kind: "scan" });
    expect(png.link).toMatch(/\.png$/);
  });

  it("takes a PDF only when it starts as one", async () => {
    const note = new File(["Notes for the clinic. See %PDF-1.4 for the format."], "notes.pdf");
    await expect(uploadFile(note, { kind: "document" })).rejects.toBeInstanceOf(WrongType);
    const { link } = await uploadFile(new File(["\n %PDF-1.7 report"], "report.pdf"), { kind: "document" });
    expect(link).toMatch(/\.pdf$/);
  });

  it("says to sign in again when the sign-in ended before the upload link was asked for", async () => {
    const { http } = await import("@/auth/httpClient");
    vi.mocked(http.get).mockRejectedValueOnce(new SignInEnded("NO_ID_TOKEN"));
    const err = await uploadFile(new File(["%PDF-1.4 report"], "report.pdf"), { kind: "document" }).catch((e: unknown) => e);
    expect(uploadErrorMessage(err)).toMatch(/^Your sign-in has ended\. Reload this page/);
  });

  it("refuses a file that is not what its zone takes, whatever it is called, and sends nothing", async () => {
    const zip = Uint8Array.of(0x50, 0x4b, 0x03, 0x04, 1, 2, 3, 4);
    await expect(uploadFile(new File([zip], "report.pdf"), { kind: "document" })).rejects.toBeInstanceOf(WrongType);
    // DICOM written without its 128-byte lead-in cannot be recognised, so it cannot be cleaned: refused.
    const raw = dicomBytes("SHARMA^LAKSHMI").subarray(132);
    await expect(uploadFile(new File([raw], "us-export.jpg"), { kind: "scan" })).rejects.toBeInstanceOf(WrongType);
    await expect(uploadFile(new File(["%PDF-1.4 report"], "report.pdf"), { kind: "scan" })).rejects.toBeInstanceOf(WrongType);
    expect(sent.body).toBeNull();
  });

  it("replaces UIDs with this browser's secret mixed in", async () => {
    const withUid = () => {
      const bytes = dicomBytes("SHARMA^LAKSHMI");
      const uid = Uint8Array.from("1.2.392.200036.9125.2.20231115", (c) => c.charCodeAt(0));
      const field = new Uint8Array([0x20, 0x00, 0x0d, 0x00, uid.length, 0, 0, 0, ...uid]);
      const at = bytes.length - 12; // before the picture
      return new File([bytes.subarray(0, at), field, bytes.subarray(at)], "IM1");
    };
    const { cleanDicom } = await import("@/breast/dicomClean");
    await uploadFile(withUid(), { kind: "dicom" });
    const first = await textOf(sent.body);
    await uploadFile(withUid(), { kind: "dicom" });
    expect(await textOf(sent.body)).toBe(first);
    const unsalted = new TextDecoder("latin1").decode(cleanDicom(new Uint8Array(await withUid().arrayBuffer())).bytes);
    expect(first).not.toContain("20231115");
    expect(first).not.toBe(unsalted);
  });

  it("cleans a DICOM file named as a picture, and stores it as DICOM", async () => {
    const file = new File([dicomBytes("SHARMA^LAKSHMI")], "us-export.jpg");
    const { link, removed } = await uploadFile(file, { kind: "scan" });
    expect(await textOf(sent.body)).not.toContain("LAKSHMI");
    expect(link).toMatch(/\.dcm$/);
    expect(removed).toContain("her details");
  });

  it("refuses a DICOM file in a report zone, whatever it is named, and sends nothing", async () => {
    const file = new File([dicomBytes("SHARMA^LAKSHMI")], "report.pdf");
    await expect(uploadFile(file, { kind: "document" })).rejects.toBeInstanceOf(WrongZone);
    expect(sent.body).toBeNull();
  });

  it("sends a PDF report unchanged", async () => {
    const file = new File(["%PDF-1.4 report"], "report.pdf");
    const { link } = await uploadFile(file, { kind: "document" });
    expect(await textOf(sent.body)).toBe("%PDF-1.4 report");
    expect(link).toMatch(/\.pdf$/);
  });

  it("counts as on its way from the moment it is chosen until it has ended", async () => {
    let during = 0;
    sent.put = async () => {
      during = uploadsGoing();
      return { status: 200 };
    };
    const done = uploadFile(new File(["%PDF-1.4 report"], "report.pdf"), { kind: "document" });
    expect(uploadsGoing()).toBe(1);
    await done;
    expect([during, uploadsGoing()]).toEqual([1, 0]);
    await expect(uploadFile(new File(["not a report"], "report.pdf"), { kind: "document" })).rejects.toBeInstanceOf(WrongType);
    expect(uploadsGoing()).toBe(0);
  });

  it("stops an upload that makes no progress for the stall time", async () => {
    vi.useFakeTimers();
    sent.put = (cfg) => new Promise((_, reject) => cfg.signal?.addEventListener("abort", () => reject(new axios.CanceledError())));
    const done = uploadFile(new File(["%PDF-1.4 report"], "report.pdf"), { kind: "document", stallMs: 30_000 });
    const failed = expect(done).rejects.toBeInstanceOf(UploadStalled);
    await vi.advanceTimersByTimeAsync(30_001);
    await failed;
  });

  it("keeps an upload going while it makes progress", async () => {
    vi.useFakeTimers();
    sent.put = (cfg) =>
      new Promise((resolve, reject) => {
        // Like a real transfer, it stops when told to: progress must keep the stall watch from doing so.
        cfg.signal?.addEventListener("abort", () => reject(new axios.CanceledError()));
        let loaded = 0;
        const tick = setInterval(() => {
          loaded += 1;
          cfg.onUploadProgress?.({ loaded, total: 5 });
          if (loaded === 5) {
            clearInterval(tick);
            resolve({ status: 200 });
          }
        }, 20_000);
      });
    const done = uploadFile(new File(["%PDF-1.4 report"], "report.pdf"), { kind: "document", stallMs: 30_000 });
    await vi.advanceTimersByTimeAsync(100_001);
    await expect(done).resolves.toMatchObject({ link: expect.stringMatching(/\.pdf$/) });
  });

  it("stops when the person cancels during the transfer, and says it was cancelled", async () => {
    const cancel = new AbortController();
    sent.put = (cfg) =>
      new Promise((resolve, reject) => {
        cfg.signal?.addEventListener("abort", () => reject(new axios.CanceledError()));
        cancel.abort(); // Cancel clicked while the file is on its way
        setTimeout(() => resolve({ status: 200 }), 10); // a transfer nobody stopped finishes
      });
    const done = uploadFile(new File(["%PDF-1.4 report"], "report.pdf"), { kind: "document", signal: cancel.signal });
    await expect(done).rejects.toBeInstanceOf(UploadCancelled);
  });

  it("stops before sending when the person cancelled first", async () => {
    const cancel = new AbortController();
    cancel.abort();
    await expect(uploadFile(new File(["%PDF-1.4 report"], "report.pdf"), { kind: "document", signal: cancel.signal })).rejects.toBeInstanceOf(
      UploadCancelled,
    );
    expect(sent.body).toBeNull();
  });
});

describe("uploadErrorMessage", () => {
  it("says what happened and what to do, by cause", async () => {
    expect(uploadErrorMessage(new UploadStalled())).toMatch(/stopped making progress/);
    expect(uploadErrorMessage(new UploadCancelled())).toBeNull();
    expect(uploadErrorMessage(new WrongZone())).toBe(
      "This is a DICOM file. DICOM images go under a mammogram or ultrasound question; add a report as a PDF, JPG or PNG.",
    );
    expect(uploadErrorMessage(new WrongType("dicom"))).toBe("This file was not recognised as a DICOM file. Only DICOM files can be added here.");
    expect(uploadErrorMessage(new WrongType("scan"))).toBe("Only DICOM, JPG or PNG files can be added here.");
    expect(uploadErrorMessage(new UploadRefused("storage", 403))).toMatch(/Storage did not accept the file \(error 403\)/);
    expect(uploadErrorMessage(new UploadRefused("link", 500))).toMatch(/server did not accept the upload \(error 500\)/);
    // The header's Sign out deletes forms not yet saved; a reload keeps them.
    expect(uploadErrorMessage(new UploadRefused("link", 401))).toBe(
      "Your sign-in has ended. Reload this page and sign in again, then add the file again. Do not use Sign out: it deletes forms not yet saved.",
    );
  });

  it("does not call a refusal with no answer a lost connection: storage can refuse that way too", () => {
    const message = uploadErrorMessage(axiosError());
    expect(message).not.toMatch(/no connection/i);
    expect(message).toMatch(/if it fails again while other pages still load, report it/);
  });

  it("says a file was not checked only when its header could not be read", async () => {
    const { DicomRefused } = await import("@/breast/dicomClean");
    expect(uploadErrorMessage(new DicomRefused("This DICOM file is cut short or damaged."))).toMatch(/could not be checked/);
    expect(uploadErrorMessage(new DicomRefused("This DICOM file has no image in it.", true))).toBe("This DICOM file has no image in it. It was not uploaded.");
  });
});

describe("fetchStoredFile and openErrorMessage", () => {
  beforeEach(() => {
    sent.sign = null;
    sent.get = null;
  });

  it("fetches a stored file through a fresh signed link", async () => {
    expect((await fetchStoredFile("https://bucket.example/org/a.dcm")).byteLength).toBe(4);
  });

  it("tells a refusal by the server apart from one by storage", async () => {
    sent.sign = () => Promise.reject(axiosError(403));
    const byServer = await fetchStoredFile("https://bucket.example/org/b.dcm").catch((e: unknown) => e);
    expect(byServer).toMatchObject({ step: "link", status: 403 });
    expect(openErrorMessage(byServer)).toMatch(/server would not give access to the file \(error 403\)/);
    expect(openErrorMessage(byServer)).not.toMatch(/Storage|Download/);

    sent.sign = null;
    sent.get = () => Promise.reject(axiosError(403));
    const byStorage = await fetchStoredFile("https://bucket.example/org/c.dcm").catch((e: unknown) => e);
    expect(byStorage).toMatchObject({ step: "storage", status: 403 });
    expect(openErrorMessage(byStorage)).toMatch(/Storage did not return the file \(error 403\)\. Download/);
  });

  it("asks for a new sign-in when the sign-in ended before the link was asked for", async () => {
    sent.sign = () => Promise.reject(new SignInEnded("NO_ID_TOKEN"));
    const err = await fetchStoredFile("https://bucket.example/org/d.dcm").catch((e: unknown) => e);
    expect(openErrorMessage(err)).toMatch(/^Your sign-in has ended\. Reload this page/);
  });

  it("asks for a new sign-in when the server says the session has ended", () => {
    expect(openErrorMessage(new FetchFailed("link", 401))).toBe(
      "Your sign-in has ended. Reload this page and sign in again to open the image. Do not use Sign out: it deletes forms not yet saved.",
    );
  });

  it("says why an image could not be opened in the viewer, and what to do instead", async () => {
    const { DicomRefused } = await import("@/breast/dicomClean");
    expect(openErrorMessage(new DicomRefused("This image is stored compressed."))).toBe("This image is stored compressed.");
    expect(openErrorMessage(new FetchFailed("storage", null))).toMatch(/could not be fetched.*download the file/i);
    expect(openErrorMessage(new FetchFailed("link", null))).toMatch(/server could not be reached/);
    expect(openErrorMessage(new Error("?"))).toMatch(/could not be opened here/);
  });
});

describe("uidSecret", () => {
  it("makes one secret per browser and keeps it", () => {
    const kept = new Map<string, string>();
    const storage = { getItem: (k: string) => kept.get(k) ?? null, setItem: (k: string, v: string) => void kept.set(k, v) };
    const first = uidSecret(storage);
    expect(first).toMatch(/^[0-9a-f]{32}$/);
    expect(uidSecret(storage)).toBe(first);
    expect(uidSecret({ getItem: () => null, setItem: () => undefined })).not.toBe(first);
  });
});
