import { Apple } from "lucide-react";
import googleLogo from "./assets/google-g.png?inline";
import type { OAuthProvider } from "./oauthService";

export function OAuthButtons({ busy, onOAuth }: { busy: boolean; onOAuth: (provider: OAuthProvider) => void }) {
  return <div className="grid grid-cols-2 gap-2">
    <button type="button" disabled={busy} onClick={() => onOAuth("google")} className="btn-secondary google-oauth-button w-full min-w-0 justify-center px-3 py-3">
      <img src={googleLogo} alt="" className="h-[18px] w-auto shrink-0" /> Продовжити з Google
    </button>
    <button type="button" disabled={busy} onClick={() => onOAuth("apple")} className="btn-secondary w-full min-w-0 justify-center py-3">
      <Apple size={16} className="hidden shrink-0 sm:block" /> Продовжити з Apple
    </button>
  </div>;
}
