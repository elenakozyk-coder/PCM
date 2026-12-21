import { json, request } from "./api";
import { PCM_STORAGE_KEYS } from "./storageKeys";

export type OAuthProvider = "google" | "apple";
export type GoogleRegistrationContext = {
  account_type: "FOP" | "Company";
  workspace_name: string;
  accepted_terms: true;
};
export type OAuthCapabilities = Record<OAuthProvider, boolean> & {
  oauth_sandbox: boolean;
  email: boolean;
  email_verification_required: boolean;
  guest: boolean;
};

export const oauthNames = { google: "Google", apple: "Apple" } as const;
export const sandboxAccounts = [
  { name: "Олена Коваленко", email: "olena.seller@gmail.com" },
  { name: "Максим Бондар", email: "max.store@icloud.com" },
];

const googleErrors: Record<string, string> = {
  state: "Термін входу через Google завершено. Спробуйте ще раз.",
  cancelled: "Вхід через Google скасовано. Ви можете повторити спробу.",
  provider: "Google тимчасово недоступний. Спробуйте пізніше.",
  verification: "Не вдалося підтвердити Google-акаунт. Спробуйте ще раз.",
  register_required: "У вас ще немає акаунту PCM. Виберіть «Продовжити з Google», щоб зареєструватися.",
  existing_account: "Акаунт із цією поштою вже існує. Увійдіть своїм способом і підключіть Google у налаштуваннях акаунту.",
  inactive: "Обліковий запис PCM недоступний.",
  invite: "Для реєстрації потрібен дійсний інвайт-код PCM Early Access.",
  link_session: "Сесія змінилася. Увійдіть до потрібного акаунту PCM та повторіть підключення Google.",
  link_email: "Виберіть Google-акаунт з тією самою електронною поштою, що й у PCM.",
  link_conflict: "Цей Google-акаунт уже пов’язаний з акаунтом PCM.",
};

export function googleErrorMessage(code: string | null) {
  if (!code) return "";
  return Object.hasOwn(googleErrors, code) ? googleErrors[code] : "Не вдалося завершити підключення Google.";
}

function betaInviteCode() {
  return sessionStorage.getItem(PCM_STORAGE_KEYS.BETA_INVITE_CODE) ||
    sessionStorage.getItem("pcm_beta_invite_code") || "";
}

function redirectToProvider(provider: OAuthProvider, url: string) {
  const destination = new URL(url);
  const allowed = provider === "google" ? "accounts.google.com" : "appleid.apple.com";
  if (destination.protocol !== "https:" || destination.hostname !== allowed ||
      destination.username || destination.password || destination.port) {
    throw new Error("Провайдер повернув недійсне посилання для входу");
  }
  location.assign(destination.href);
}

export async function startOAuth(provider: OAuthProvider, registration?: GoogleRegistrationContext) {
  const context = { workspace_name: "Мій робочий простір", account_type: "FOP" };
  const googleContext = registration
    ? { ...registration, mode: "register", invite_code: betaInviteCode() }
    : { mode: "login" };
  const body = provider === "google" ? googleContext : context;
  const { url } = await request<{ url: string }>(`/auth/${provider}/start`, json("POST", body));
  redirectToProvider(provider, url);
}

export async function linkGoogle(password?: string) {
  const { url } = await request<{ url: string }>("/auth/google/link/start", json("POST", { password }));
  redirectToProvider("google", url);
}

export function startSandboxOAuth(provider: OAuthProvider, name: string, email: string) {
  return request<unknown>("/auth/oauth/sandbox", json("POST", {
    provider, name, email,
    invite_code: betaInviteCode(),
  }));
}
