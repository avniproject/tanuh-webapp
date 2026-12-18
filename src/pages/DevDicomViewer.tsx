import { Box, Button, Typography } from "@mui/material";
import { useState } from "react";
import { cleanDicom } from "@/breast/dicomClean";
import { DicomViewer } from "@/breast/DicomViewer";

/**
 * Development only (PE-317): opens a DICOM file from this computer in the app's viewer, after the
 * same clean-up an upload gets. It exists so the viewer can be checked without storage. The route
 * is not part of a production build (App.tsx).
 */
export function DevDicomViewer() {
  const [file, setFile] = useState<File | null>(null);
  const [removed, setRemoved] = useState<string[] | null>(null);
  return (
    <Box sx={{ p: 3 }}>
      <Typography variant="h6" component="h1">
        DICOM viewer check
      </Typography>
      <Typography variant="body2" color="text.secondary" sx={{ mb: 2 }}>
        Development only. The file stays on this computer.
      </Typography>
      <Button variant="outlined" component="label">
        Choose a DICOM file
        <input
          hidden
          type="file"
          data-testid="dev-dicom-input"
          onChange={(e) => {
            setRemoved(null);
            setFile(e.target.files?.[0] ?? null);
          }}
        />
      </Button>
      {removed && (
        <Typography variant="body2" sx={{ mt: 2 }} data-testid="dev-dicom-removed">
          Removed before viewing: {removed.length ? removed.sort().join(", ") : "nothing"}
        </Typography>
      )}
      {file && (
        <DicomViewer
          title={`Check · ${file.size > 1_000_000 ? `${(file.size / 1_000_000).toFixed(1)} MB` : `${file.size} bytes`}`}
          load={async () => {
            const cleaned = cleanDicom(await file.arrayBuffer());
            setRemoved(cleaned.removed);
            return cleaned.bytes.buffer as ArrayBuffer;
          }}
          onClose={() => setFile(null)}
        />
      )}
    </Box>
  );
}
