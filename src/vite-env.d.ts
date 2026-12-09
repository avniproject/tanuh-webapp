/// <reference types="vite/client" />

interface ImportMetaEnv {
  readonly VITE_AVNI_API_BASE_URL: string;
  readonly VITE_DQS_API_BASE_URL?: string;
  readonly VITE_DQS_TENANT?: string;
  /** "false" turns every file upload off for the site (PE-317). Anything else, or unset, leaves them on. */
  readonly VITE_BREAST_UPLOADS_ENABLED?: string;
  /** The self-breast-examination video's address, where a site's differs from the built-in one (PE-317). */
  readonly VITE_BREAST_SELF_EXAM_VIDEO_URL?: string;
}

interface ImportMeta {
  readonly env: ImportMetaEnv;
}

declare module "*.svg" {
  const src: string;
  export default src;
}
