import type { Session } from "@supabase/supabase-js";

export type MobileWebSession = Session;

export interface MobileApiErrorShape {
  status: number;
  code: string;
  message: string;
  retryable: boolean;
}

export interface MobileApiFetchOptions {
  retryOn401?: boolean;
  expectedUserId?: string;
  onDispatch?: () => void;
}

export interface MobileWebRuntimeConfig {
  supabaseUrl: string;
  supabaseAnonKey: string;
  firstDraftEnabled?: boolean;
  draftsEnabled?: boolean;
  stripePublishableKey?: string;
  guestWalletKey?: string;
  protectedPreview?: boolean;
  userModelsEnabled?: boolean;
}

declare global {
  interface Window {
    __AUTOLISTER_MOBILE_WEB_CONFIG__?: MobileWebRuntimeConfig;
  }
}
