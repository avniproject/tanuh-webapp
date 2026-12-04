import { Box, Button, Link, Stack, Typography } from "@mui/material";
import { useMemo, useState } from "react";
import { CR } from "@/theme/tokens";
import { SELF_EXAM_VIDEO_URL, qrModules } from "./selfExamVideoLink";

function QrCode({ text, label }: { text: string; label: string }) {
  const modules = useMemo(() => qrModules(text), [text]);
  const quiet = 4; // the white margin a scanner needs
  const side = modules.length + quiet * 2;
  return (
    <Box
      component="svg"
      role="img"
      aria-label={label}
      viewBox={`0 0 ${side} ${side}`}
      shapeRendering="crispEdges"
      sx={{ width: 148, height: 148, bgcolor: "#fff", borderRadius: CR.radius.input, border: `1px solid ${CR.border}`, flexShrink: 0 }}
    >
      {modules.flatMap((row, r) => row.map((dark, c) => (dark ? <rect key={`${r}-${c}`} x={c + quiet} y={r + quiet} width={1} height={1} fill="#000" /> : null)))}
    </Box>
  );
}

export function SelfExamVideo({ url = SELF_EXAM_VIDEO_URL }: { url?: string }) {
  const [playing, setPlaying] = useState(false);
  return (
    <Box
      data-testid="self-exam-video"
      sx={{ mb: 1.5, p: 2, border: `1px solid ${CR.border}`, borderRadius: CR.radius.panel, bgcolor: CR.hover }}
    >
      <Typography sx={{ fontFamily: CR.font, fontSize: 15, fontWeight: 600, color: CR.text }}>Self-breast examination video</Typography>
      <Stack direction={{ xs: "column", sm: "row" }} spacing={2} alignItems={{ sm: "center" }} sx={{ mt: 1.5 }}>
        <QrCode text={url} label="QR code for the self-breast examination video" />
        <Box sx={{ minWidth: 0 }}>
          <Typography sx={{ fontFamily: CR.font, fontSize: 14, color: CR.text }}>
            She can scan the code with her phone's camera to watch it on her own phone, or open the link.
          </Typography>
          <Link
            href={url}
            target="_blank"
            rel="noopener noreferrer"
            sx={{ display: "block", mt: 0.75, fontFamily: CR.font, fontSize: 14, overflowWrap: "anywhere" }}
          >
            {url}
          </Link>
          <Button variant="outlined" onClick={() => setPlaying((p) => !p)} sx={{ mt: 1.5, textTransform: "none" }} aria-expanded={playing}>
            {playing ? "Hide video" : "Play here"}
          </Button>
        </Box>
      </Stack>
      {playing && (
        // preload="metadata": the video's first bytes only, until Play is pressed in the player.
        <Box component="video" controls preload="metadata" src={url} sx={{ display: "block", mt: 2, width: "100%", maxHeight: 480, bgcolor: "#000", borderRadius: CR.radius.input }}>
          Your browser cannot play this video. Open the link instead.
        </Box>
      )}
    </Box>
  );
}
