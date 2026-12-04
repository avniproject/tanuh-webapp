/// <reference types="vite/client" />

interface ImportMetaEnv {
  readonly VITE_AVNI_API_BASE_URL: string;
  readonly VITE_DQS_API_BASE_URL?: string;
  readonly VITE_DQS_TENANT?: string;
  /** "false" turns every file upload off for the site (PE-317). Anything else, or unset, leaves them on. */
  readonly VITE_BREAST_UPLOADS_ENABLED?: string;
}

interface ImportMeta {
  readonly env: ImportMetaEnv;
}

declare module "*.svg" {
  const src: string;
  export default src;
}
