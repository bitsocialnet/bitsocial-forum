/// <reference types="vite/client" />

interface ImportMetaEnv {
  readonly VITE_APP_VERSION: string;
  readonly VITE_FORGE_RPC_URL?: string;
  readonly VITE_FORGE_RPC_TURNSTILE_SITEKEY?: string;
}
