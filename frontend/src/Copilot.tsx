import {
  useCallback,
  useEffect,
  useId,
  useLayoutEffect,
  useRef,
  useState,
} from "react";
import {
  ArrowUpRight,
  CircleHelp,
  MessageCircle,
  Plus,
  RefreshCw,
  Send,
  ShieldCheck,
  Sparkles,
  Square,
  X,
} from "lucide-react";
import { Spinner } from "./components";
import { StarMascot } from "./Mascot";
import {
  getCopilotCapabilities,
  routeLabels,
  sendCopilotCommand,
  type CopilotCapabilities,
} from "./copilotApi";
import { answerCatalogQuestion } from "./aiAutofillOrchestrator";
import { useOpenRouter } from "./OpenRouterContext";
import { usePermissions } from "./usePermissions";
import type { Route, User, Workspace } from "./types";

type Message = {
  role: "user" | "assistant";
  text: string;
  source?: "local" | "claude" | "openrouter";
};
const welcome: Message = {
  role: "assistant",
  text: "Привіт! Я Sparky ✨ Допоможу знайти потрібний розділ. Напишіть «Відкрий налаштування профілю» або оберіть швидку дію.",
};
const shortcuts = [
  { label: "Каталог", command: "Відкрий каталог" },
  { label: "Тарифи", command: "Відкрий тарифи" },
  { label: "Профіль", command: "Відкрий налаштування профілю" },
  { label: "Журнал", command: "Покажи журнал" },
  { label: "Бібліотека знань", command: "Відкрий бібліотеку знань" },
  { label: "Новий простір", command: "Додай робочий простір" },
];

export function Copilot({
  workspace,
  user,
  route,
  blocked,
  onNavigate,
  onWorkspace,
}: {
  workspace: Workspace;
  user: User;
  route: Route;
  blocked: boolean;
  onNavigate: (route: Route) => void;
  onWorkspace: (opener: HTMLElement | null) => void;
}) {
  const ai = useOpenRouter();
  const liveAi = ai.ready && usePermissions(workspace).canEditContent;
  const [open, setOpen] = useState(false);
  const [message, setMessage] = useState("");
  const [messages, setMessages] = useState<Message[]>([welcome]);
  const [busy, setBusy] = useState(false);
  const [capabilities, setCapabilities] = useState<CopilotCapabilities | null>(
    null,
  );
  const [checking, setChecking] = useState(true);
  const [error, setError] = useState("");
  const [reload, setReload] = useState(0);
  const input = useRef<HTMLTextAreaElement>(null);
  const cancelButton = useRef<HTMLButtonElement>(null);
  const wasBusy = useRef(false);
  const toggle = useRef<HTMLButtonElement>(null);
  const transcript = useRef<HTMLDivElement>(null);
  const panel = useRef<HTMLElement>(null);
  const pending = useRef<AbortController | null>(null);
  const requestId = useRef(0);
  const heading = useId();
  const panelId = useId();
  const append = useCallback(
    (next: Message) =>
      setMessages((previous) => [...previous, next].slice(-100)),
    [],
  );
  const cancel = useCallback(
    (explain = false) => {
      if (!pending.current) return;
      pending.current.abort();
      pending.current = null;
      requestId.current++;
      setBusy(false);
      if (explain)
        append({
          role: "assistant",
          text: "Очікування скасовано. Дію помічника не виконано.",
        });
    },
    [append],
  );
  const close = useCallback(() => {
    cancel(true);
    setOpen(false);
    toggle.current?.focus();
  }, [cancel]);

  useLayoutEffect(
    () => () => {
      pending.current?.abort();
      requestId.current++;
    },
    [],
  );
  useLayoutEffect(() => {
    cancel(true);
  }, [route, cancel]);
  useLayoutEffect(() => {
    const justFinished = wasBusy.current && !busy;
    wasBusy.current = busy;
    if (!open || blocked) return;
    // Disabled inputs lose focus. Keep Escape and cancellation reachable while
    // waiting, then return to the composer without stealing focus from the app.
    if (busy) cancelButton.current?.focus();
    else if (
      justFinished &&
      (document.activeElement === document.body ||
        panel.current?.contains(document.activeElement))
    )
      input.current?.focus();
  }, [busy, open, blocked]);
  useEffect(() => {
    if (blocked) close();
  }, [blocked, close]);
  useEffect(() => {
    if (!open) return;
    const controller = new AbortController();
    setChecking(true);
    setError("");
    setCapabilities(null);
    getCopilotCapabilities(workspace.id, controller.signal)
      .then((next) => {
        if (!controller.signal.aborted) setCapabilities(next);
      })
      .catch((cause) => {
        if (!controller.signal.aborted) setError((cause as Error).message);
      })
      .finally(() => {
        if (!controller.signal.aborted) setChecking(false);
      });
    return () => controller.abort();
  }, [open, reload, workspace.id, workspace.mcp_enabled]);
  useEffect(() => {
    if (!open) return;
    input.current?.focus();
    const escape = (event: KeyboardEvent) => {
      const modal = document.querySelector(
        '[role="dialog"][aria-modal="true"]',
      );
      if (
        event.key === "Escape" &&
        !modal &&
        (panel.current?.contains(event.target as Node) ||
          event.target === toggle.current)
      ) {
        event.preventDefault();
        close();
      }
    };
    document.addEventListener("keydown", escape);
    return () => document.removeEventListener("keydown", escape);
  }, [open, close]);
  useEffect(() => {
    if (transcript.current)
      transcript.current.scrollTop = transcript.current.scrollHeight;
  }, [messages, busy, open]);

  async function send(text: string) {
    if (pending.current || checking || !capabilities || blocked || !text.trim())
      return;
    if (document.querySelector('[role="dialog"][aria-modal="true"]')) {
      setError("Спочатку завершіть роботу з відкритою формою");
      return;
    }
    const controller = new AbortController();
    const id = ++requestId.current;
    const startedHash = window.location.hash;
    pending.current = controller;
    setBusy(true);
    setError("");
    append({ role: "user", text: text.trim() });
    try {
      const result = await sendCopilotCommand(
        workspace.id,
        text,
        ["products", "inventory", "billing", "library", "settings", "logs", "achievements"].includes(route) ? route : "products",
        controller.signal,
        true,
      );
      const answer = !result && liveAi ? await answerCatalogQuestion(text, {
        connection: ai.getConnection(), signal: controller.signal,
      }) : null;
      if (controller.signal.aborted || id !== requestId.current) return;
      if (window.location.hash !== startedHash) {
        cancel(true);
        return;
      }
      pending.current = null;
      setBusy(false);
      setMessage("");
      if (document.querySelector('[role="dialog"][aria-modal="true"]')) {
        append({
          role: "assistant",
          text: "Дію не виконано. Спочатку завершіть роботу з відкритою формою, а потім надішліть команду ще раз.",
        });
        return;
      }
      if (!result) {
        append({
          role: "assistant", source: answer ? "openrouter" : "local",
          text: answer?.value ?? "Цю команду не розпізнано. Оберіть швидку дію або напишіть «Допомога».",
        });
      } else if (result.action === "navigate") {
        append({
          role: "assistant",
          source: result.source,
          text:
            result.route === route
              ? `Ви вже в розділі «${routeLabels[result.route]}».`
              : `Відкрито розділ «${routeLabels[result.route]}».`,
        });
        onNavigate(result.route);
      } else if (result.action === "open_workspace") {
        if (user.is_guest || !capabilities.can_create_workspace) {
          append({
            role: "assistant",
            source: result.source,
            text: "Додаткові простори доступні зареєстрованим користувачам.",
          });
          return;
        }
        append({
          role: "assistant",
          source: result.source,
          text: "Відкрито форму нового простору. Заповніть і підтвердьте її, щоб створити простір.",
        });
        setOpen(false);
        onWorkspace(toggle.current);
      } else
        append({
          role: "assistant",
          source: result.source,
          text: result.message,
        });
    } catch (cause) {
      if (!controller.signal.aborted && id === requestId.current) {
        setError((cause as Error).message);
        setMessage(text);
      }
    } finally {
      if (id === requestId.current) {
        pending.current = null;
        setBusy(false);
      }
    }
  }

  return (
    <div className="copilot-anchor" hidden={blocked}>
      {open && !blocked && (
        <section
          ref={panel}
          id={panelId}
          className="copilot-panel"
          role="dialog"
          aria-modal="false"
          aria-labelledby={heading}
        >
          <header className="flex items-center gap-3 p-4 border-b border-slate-100 dark:border-slate-800 shrink-0">
            <span className="rounded-xl p-2 bg-emerald-50 dark:bg-emerald-950 text-brand">
              <MessageCircle size={19} />
            </span>
            <div className="min-w-0 flex-1">
              <h2 id={heading} className="text-sm font-semibold">
                Помічник каталогу
              </h2>
              <p className="text-[10px] text-muted mt-1 truncate">
                {workspace.name}
              </p>
            </div>
            <button
              className="icon-btn"
              aria-label="Закрити помічника"
              onClick={close}
            >
              <X size={17} />
            </button>
          </header>
          <div className="p-4 border-b border-slate-100 dark:border-slate-800 shrink-0">
            {checking ? (
              <p
                role="status"
                className="text-xs text-muted flex gap-2 items-center"
              >
                <Spinner /> Перевіряємо режим…
              </p>
            ) : (
              capabilities && (
                <>
                  <p
                    className="text-xs font-semibold text-brand flex gap-2 items-center"
                    role="status"
                  >
                    {!liveAi ? (
                      <ShieldCheck size={14} />
                    ) : (
                      <Sparkles size={14} />
                    )}
                    {!liveAi
                      ? "Швидкі команди · без AI"
                      : "Швидкі команди та OpenRouter"}
                  </p>
                  <p className="text-[11px] leading-5 text-muted mt-2">
                    {liveAi ? "OpenRouter відповідає на запитання про товари та каталог." : "Оберіть швидку дію для переходу до розділу."}
                  </p>
                  <div
                    className="grid grid-cols-2 gap-2 mt-3"
                    aria-label="Швидкі дії помічника"
                  >
                    {shortcuts.map((shortcut) => (
                      <button
                        key={shortcut.command}
                        type="button"
                        className="copilot-shortcut"
                        disabled={busy}
                        onClick={() => {
                          void send(shortcut.command);
                        }}
                      >
                        <span>{shortcut.label}</span>
                        {shortcut.label === "Новий простір" ? (
                          <Plus size={13} />
                        ) : (
                          <ArrowUpRight size={13} />
                        )}
                      </button>
                    ))}
                  </div>
                </>
              )
            )}
          </div>
          <div
            className="copilot-transcript"
            role="log"
            aria-label="Розмова з помічником"
            aria-live="polite"
            aria-relevant="additions"
            aria-busy={busy}
            ref={transcript}
          >
            {messages.map((item, index) => (
              <div
                key={index}
                className={`chat-message ${item.role === "user" ? "user" : ""}`}
              >
                {item.text}
                {item.source && (
                  <span className="block text-[9px] text-muted mt-1.5">
                    {item.source === "local"
                      ? "Швидка команда"
                      : "Відповідь OpenRouter"}
                  </span>
                )}
              </div>
            ))}
            {busy && (
              <div
                className="text-xs text-muted flex items-center gap-2"
                role="status"
              >
                <Spinner /> Обробляємо запит…
              </div>
            )}
          </div>
          {error && (
            <div className="px-4 pb-3 shrink-0">
              <p role="alert" className="error-banner text-xs">
                {error}
              </p>
              {!capabilities && !checking && (
                <button
                  className="text-xs text-brand underline flex gap-1 mt-2 items-center"
                  onClick={() => setReload((value) => value + 1)}
                >
                  <RefreshCw size={12} /> Повторити перевірку
                </button>
              )}
            </div>
          )}
          <form
            className="p-3 border-t border-slate-100 dark:border-slate-800 shrink-0"
            onSubmit={(event) => {
              event.preventDefault();
              void send(message);
            }}
          >
            <div className="flex gap-2 items-end">
              <textarea
                ref={input}
                className="input text-xs resize-none min-h-11"
                rows={2}
                aria-label="Повідомлення помічнику"
                placeholder="Наприклад: відкрий тарифи"
                maxLength={2000}
                value={message}
                disabled={busy}
                onChange={(event) => {
                  setMessage(event.target.value);
                  if (capabilities) setError("");
                }}
                onKeyDown={(event) => {
                  if (
                    event.key === "Enter" &&
                    !event.shiftKey &&
                    !event.nativeEvent.isComposing
                  ) {
                    event.preventDefault();
                    void send(message);
                  }
                }}
              />
              {busy ? (
                <button
                  type="button"
                  ref={cancelButton}
                  className="btn-secondary px-3 h-11"
                  aria-label="Скасувати запит"
                  onClick={() => cancel(true)}
                >
                  <Square size={15} />
                </button>
              ) : (
                <button
                  className="btn-primary px-3 h-11"
                  disabled={checking || !capabilities || !message.trim()}
                  aria-label="Надіслати повідомлення"
                >
                  <Send size={16} />
                </button>
              )}
            </div>
            <p className="text-[10px] text-muted mt-2 flex gap-1.5 items-center">
              <CircleHelp size={12} /> Enter — надіслати · Shift+Enter — новий
              рядок
            </p>
          </form>
        </section>
      )}
      <button
        ref={toggle}
        className="copilot-toggle"
        aria-label={open ? "Сховати AI-помічника" : "Відкрити AI-помічника"}
        aria-expanded={open}
        aria-controls={open ? panelId : undefined}
        onClick={() => (open ? close() : setOpen(true))}
      >
        <StarMascot />
        <span>Sparky</span>
      </button>
    </div>
  );
}
