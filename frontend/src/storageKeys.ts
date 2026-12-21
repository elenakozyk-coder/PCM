export const PCM_STORAGE_KEYS = {
  BETA_UNLOCKED: "pcm_beta_access_granted_v1",
  PENDING_DEEP_LINK: "pcm_pending_deep_link_v1",
  BETA_INVITE_CODE: "pcm_active_invite_code",
  DEV_VERIFICATION_CODE: "pcm_dev_verification_code",
  ACTIVE_WORKSPACE: "active-workspace",
  AUTH_SESSION: "pcm_auth_session_v1",
  REGISTERED_USERS: "pcm_local_users_v1",
  LOGIN_THROTTLE: "pcm_login_throttle_v1",
  RESET_TOKENS: "pcm_password_reset_tokens_v1",
  TEAM_MEMBERS: "pcm_team_members_v1",
  TEAM_INVITES: "pcm_team_invites_v1",
  PRODUCTS_PREFIX: "pcm_products_v1_",
  CATALOG_PAGE_SIZE: "pcm_catalog_page_size_v1",
  INTEGRATION_CONFIG: "pcm_integrations_config_v1",
  SYNC_HISTORY_LOG: "pcm_marketplace_sync_logs_v1",
  MEDIA_INDEXED_DB_NAME: "pcm_media_db_v1",
  MEDIA_INDEXED_DB_STORE: "product_images",
} as const;

const LEGACY_BETA_UNLOCKED = "pcm_beta_unlocked";

export function betaUnlocked() {
  return sessionStorage.getItem(PCM_STORAGE_KEYS.BETA_UNLOCKED) === "true" ||
    sessionStorage.getItem(LEGACY_BETA_UNLOCKED) === "true";
}

export function unlockBeta(code?: string) {
  sessionStorage.setItem(PCM_STORAGE_KEYS.BETA_UNLOCKED, "true");
  if (code) sessionStorage.setItem(PCM_STORAGE_KEYS.BETA_INVITE_CODE, code);
}
