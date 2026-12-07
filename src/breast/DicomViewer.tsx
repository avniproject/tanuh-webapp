import { Alert, Box, Button, CircularProgress, Dialog, IconButton, Slider, Stack, Typography } from "@mui/material";
import CloseIcon from "@mui/icons-material/Close";
import { useCallback, useEffect, useRef, useState } from "react";
import { fitViewport, readDicomImage, renderDicom, type DicomImage, type Viewport, type Window } from "./dicomImage";
import { openErrorMessage } from "@/api/mediaUpload";

// PE-317: a mammogram opened in the app. One image at a time, with zoom, pan, brightness and
// contrast. Nothing is drawn on the image and nothing is saved: it is for looking. The file's
// header is never shown, so no name appears here even from a file uploaded before the clean-up.

interface Props {
  /** What the image is, in words: "Left breast · file 1". */
  title: string;
  /** Fetches the file. Called once when the viewer opens. */
  load: () => Promise<ArrayBuffer>;
  onClose: () => void;
}

const MAX_SCALE = 8; // eight screen pixels to one image pixel: past this there is nothing more to see

export function DicomViewer({ title, load, onClose }: Props) {
  const [image, setImage] = useState<DicomImage | null>(null);
  const [problem, setProblem] = useState<string | null>(null);
  const [viewport, setViewport] = useState<Viewport | null>(null);
  const [level, setLevel] = useState<Window | null>(null);
  const [invert, setInvert] = useState(false);
  /** The frame shown, for a file holding several (a stack); 0 for an ordinary image. */
  const [shown, setShown] = useState(0);
  const [size, setSize] = useState({ width: 0, height: 0 });
  const frame = useRef<HTMLDivElement>(null);
  const canvas = useRef<HTMLCanvasElement>(null);
  const drag = useRef<{ x: number; y: number } | null>(null);
  const loadRef = useRef(load);

  useEffect(() => {
    let cancelled = false;
    loadRef
      .current()
      .then((bytes) => {
        if (cancelled) return;
        const read = readDicomImage(bytes);
        setImage(read);
        setLevel(read.window);
      })
      .catch((err: unknown) => {
        if (cancelled) return;
        setProblem(openErrorMessage(err));
      });
    return () => {
      cancelled = true;
    };
  }, []);

  // The canvas takes the size of the space it is given, and is redrawn when that changes.
  useEffect(() => {
    const el = frame.current;
    if (!el) return;
    const measure = () => setSize({ width: Math.floor(el.clientWidth), height: Math.floor(el.clientHeight) });
    measure();
    const observer = new ResizeObserver(measure);
    observer.observe(el);
    return () => observer.disconnect();
  }, [image]);

  const fit = useCallback(() => {
    if (image && size.width && size.height) setViewport(fitViewport(image, size.width, size.height));
  }, [image, size.width, size.height]);
  // The first size seen fits the whole image; a later resize keeps what the user was looking at.
  useEffect(() => {
    if (image && !viewport && size.width && size.height) fit();
  }, [image, viewport, size.width, size.height, fit]);

  useEffect(() => {
    const el = canvas.current;
    if (!el || !image || !viewport || !level || !size.width || !size.height) return;
    el.width = size.width;
    el.height = size.height;
    const context = el.getContext("2d");
    if (!context) return;
    const pixels = context.createImageData(size.width, size.height);
    renderDicom(image, pixels.data, size.width, size.height, viewport, level, invert, shown);
    context.putImageData(pixels, 0, 0);
  }, [image, viewport, level, invert, shown, size.width, size.height]);

  // ← and → step through the frames of a stack.
  const frames = image?.frames ?? 1;
  useEffect(() => {
    if (frames < 2) return;
    const onKey = (e: KeyboardEvent) => {
      // A focused slider has already used the key (brightness, contrast, or the frame slider itself).
      if (e.defaultPrevented) return;
      if (e.key === "ArrowLeft") setShown((f) => Math.max(0, f - 1));
      if (e.key === "ArrowRight") setShown((f) => Math.min(frames - 1, f + 1));
    };
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, [frames]);

  const minScale = image && size.width ? fitViewport(image, size.width, size.height).scale / 2 : 0.01;
  /** Zooms by a factor, keeping the image point under (x, y) of the canvas where it is. */
  const zoom = (factor: number, x = size.width / 2, y = size.height / 2) =>
    setViewport((v) => {
      if (!v) return v;
      const scale = Math.min(MAX_SCALE, Math.max(minScale, v.scale * factor));
      const px = v.centerX + (x - size.width / 2) / v.scale;
      const py = v.centerY + (y - size.height / 2) / v.scale;
      return { scale, centerX: px - (x - size.width / 2) / scale, centerY: py - (y - size.height / 2) / scale };
    });

  // React's own wheel listener cannot stop the page scrolling behind the image, so this one is added by hand.
  const zoomRef = useRef(zoom);
  zoomRef.current = zoom;
  useEffect(() => {
    const el = canvas.current;
    if (!el) return;
    const onWheel = (e: WheelEvent) => {
      e.preventDefault();
      const box = el.getBoundingClientRect();
      zoomRef.current(e.deltaY < 0 ? 1.15 : 1 / 1.15, e.clientX - box.left, e.clientY - box.top);
    };
    el.addEventListener("wheel", onWheel, { passive: false });
    return () => el.removeEventListener("wheel", onWheel);
  }, [image]);

  const span = image ? Math.max(1, image.range.max - image.range.min) : 1;
  const percent = viewport ? Math.round(viewport.scale * 100) : 0;
  const tool = { textTransform: "none", color: "#fff", borderColor: "rgba(255,255,255,0.4)", whiteSpace: "nowrap" } as const;

  return (
    <Dialog open fullScreen onClose={onClose} PaperProps={{ sx: { bgcolor: "#111", color: "#fff" } }}>
      <Stack direction="row" alignItems="center" spacing={2} sx={{ px: 2, py: 1, borderBottom: "1px solid rgba(255,255,255,0.15)", flexWrap: "wrap", rowGap: 1 }}>
        <Typography sx={{ fontWeight: 600 }} data-testid="dicom-viewer-title">
          {title}
        </Typography>
        <Box sx={{ flexGrow: 1 }} />
        {image && viewport && level && (
          <>
            <Stack direction="row" alignItems="center" spacing={1}>
              <Button size="small" variant="outlined" sx={tool} onClick={() => zoom(1 / 1.4)} aria-label="Zoom out">
                −
              </Button>
              <Typography sx={{ fontSize: 13, minWidth: 48, textAlign: "center" }} data-testid="dicom-viewer-zoom">
                {percent}%
              </Typography>
              <Button size="small" variant="outlined" sx={tool} onClick={() => zoom(1.4)} aria-label="Zoom in">
                +
              </Button>
              <Button size="small" variant="outlined" sx={tool} onClick={fit}>
                Fit
              </Button>
              <Button size="small" variant="outlined" sx={tool} onClick={() => setViewport((v) => v && { ...v, scale: 1 })}>
                Actual size
              </Button>
            </Stack>
            {frames > 1 && (
              <Stack direction="row" alignItems="center" spacing={1} sx={{ width: 240 }}>
                <Typography sx={{ fontSize: 13, whiteSpace: "nowrap" }} data-testid="dicom-viewer-frame">
                  Frame {shown + 1} of {frames}
                </Typography>
                <Slider
                  size="small"
                  aria-label="Frame"
                  min={1}
                  max={frames}
                  step={1}
                  value={shown + 1}
                  onChange={(_, v) => setShown((v as number) - 1)}
                  sx={{ color: "#fff" }}
                />
              </Stack>
            )}
            <Stack direction="row" alignItems="center" spacing={1} sx={{ width: 200 }}>
              <Typography sx={{ fontSize: 13 }}>Brightness</Typography>
              <Slider
                size="small"
                aria-label="Brightness"
                min={image.range.min}
                max={image.range.max}
                // Sliding right brightens. With high values drawn white, that moves the window's centre down
                // the scale of values; with them drawn black (MONOCHROME1, or Invert), up.
                value={image.inverted !== invert ? level.center : image.range.min + image.range.max - level.center}
                onChange={(_, v) =>
                  setLevel({ ...level, center: image.inverted !== invert ? (v as number) : image.range.min + image.range.max - (v as number) })
                }
                sx={{ color: "#fff" }}
              />
            </Stack>
            <Stack direction="row" alignItems="center" spacing={1} sx={{ width: 200 }}>
              <Typography sx={{ fontSize: 13 }}>Contrast</Typography>
              <Slider
                size="small"
                aria-label="Contrast"
                min={0}
                max={100}
                // Sliding right narrows the window, which is what raises contrast.
                value={100 - Math.min(100, (level.width / (span * 1.5)) * 100)}
                onChange={(_, v) => setLevel({ ...level, width: Math.max(span * 0.01, ((100 - (v as number)) / 100) * span * 1.5) })}
                sx={{ color: "#fff" }}
              />
            </Stack>
            <Button size="small" variant="outlined" sx={tool} onClick={() => setInvert((i) => !i)} aria-pressed={invert}>
              Invert
            </Button>
            <Button
              size="small"
              variant="outlined"
              sx={tool}
              onClick={() => {
                setLevel(image.window);
                setInvert(false);
                fit();
              }}
            >
              Reset
            </Button>
          </>
        )}
        <IconButton onClick={onClose} aria-label="Close" sx={{ color: "#fff" }}>
          <CloseIcon />
        </IconButton>
      </Stack>
      <Box ref={frame} sx={{ flex: 1, minHeight: 0, position: "relative", overflow: "hidden", bgcolor: "#000" }}>
        {!image && !problem && (
          <Stack alignItems="center" justifyContent="center" spacing={1.5} sx={{ position: "absolute", inset: 0 }}>
            <CircularProgress sx={{ color: "#fff" }} />
            <Typography sx={{ fontSize: 14, color: "rgba(255,255,255,0.8)" }}>Opening the image. DICOM files can be large.</Typography>
          </Stack>
        )}
        {problem && (
          <Stack alignItems="center" justifyContent="center" sx={{ position: "absolute", inset: 0, p: 3 }}>
            <Alert severity="warning" sx={{ maxWidth: 560 }}>
              {problem}
            </Alert>
          </Stack>
        )}
        {image && image.notes.length > 0 && (
          <Alert severity="info" sx={{ position: "absolute", top: 12, left: 12, right: 12, zIndex: 1, py: 0 }} data-testid="dicom-viewer-notes">
            {image.notes.join(" ")}
          </Alert>
        )}
        {image && (
          <canvas
            ref={canvas}
            data-testid="dicom-viewer-canvas"
            style={{ display: "block", width: "100%", height: "100%", cursor: "grab", touchAction: "none" }}
            onPointerDown={(e) => {
              drag.current = { x: e.clientX, y: e.clientY };
              e.currentTarget.setPointerCapture(e.pointerId);
            }}
            onPointerMove={(e) => {
              const from = drag.current;
              if (!from) return;
              const dx = e.clientX - from.x;
              const dy = e.clientY - from.y;
              drag.current = { x: e.clientX, y: e.clientY };
              setViewport((v) => v && { ...v, centerX: v.centerX - dx / v.scale, centerY: v.centerY - dy / v.scale });
            }}
            onPointerUp={() => (drag.current = null)}
            onPointerCancel={() => (drag.current = null)}
            onDoubleClick={fit}
          />
        )}
      </Box>
      {image && (
        <Typography sx={{ px: 2, py: 0.75, fontSize: 12.5, color: "rgba(255,255,255,0.7)", borderTop: "1px solid rgba(255,255,255,0.15)" }}>
          Scroll to zoom · drag to move · double-click to fit{frames > 1 ? " · ← → to change frame" : ""} · {image.columns} ×{" "}
          {image.rows} pixels{frames > 1 ? `, ${frames} frames` : ""}. For viewing only: use the hospital's own workstation to report.
        </Typography>
      )}
    </Dialog>
  );
}
