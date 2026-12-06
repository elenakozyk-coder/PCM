import { useState, type FormEvent } from "react";
import { CheckCircle2 } from "lucide-react";
import { json, request } from "./api";
import { Spinner } from "./components";

const QUESTIONS = [
  "Як ви зараз ведете товарний каталог?",
  "Скільки товарів у вашому асортименті?",
  "Які маркетплейси найбільше використовуєте?",
  "Найбільша рутина при підготовці карток?",
  "Як використовуватимете ШІ в PCM?",
  "Скільки працівників має доступ до каталогу?",
  "Що найважливіше для першого місяця користування?",
] as const;

export function OnboardingSurveyModal({ onComplete, busy }: { onComplete: () => Promise<void> | void; busy: boolean }) {
  const [answers, setAnswers] = useState<string[]>(() => QUESTIONS.map(() => ""));
  const [submitting, setSubmitting] = useState(false);
  const [error, setError] = useState("");

  async function submit(event: FormEvent) {
    event.preventDefault();
    if (answers.some((answer) => !answer.trim())) {
      setError("Дайте коротку відповідь на всі 7 питань");
      return;
    }
    setSubmitting(true);
    setError("");
    try {
      await request("/beta/onboarding", json("POST", { answers: Object.fromEntries(QUESTIONS.map((q, i) => [q, answers[i]])) }));
    } catch {
      // Beta onboarding remains non-blocking if the beta endpoint is unavailable.
    }
    await onComplete();
    setSubmitting(false);
  }

  return (
    <div className="fixed inset-0 z-50 grid place-items-center overflow-y-auto bg-slate-950/70 p-4 backdrop-blur-sm">
      <form onSubmit={submit} className="panel my-6 max-h-[92vh] w-full max-w-xl overflow-y-auto p-6">
        <div className="flex items-center gap-3">
          <CheckCircle2 className="text-brand" />
          <div>
            <div className="section-kicker">ОНБОРДИНГ</div>
            <h2 className="mt-1 text-xl font-semibold">7 питань про ваші задачі</h2>
          </div>
        </div>
        <div className="mt-5 space-y-4">
          {QUESTIONS.map((question, index) => (
            <label key={question} className="field-label">
              {index + 1}. {question}
              <input
                className="input w-full"
                required
                value={answers[index]}
                onChange={(event) => setAnswers((current) => current.map((answer, i) => i === index ? event.target.value : answer))}
              />
            </label>
          ))}
        </div>
        {error && <p role="alert" className="error-banner mt-4">{error}</p>}
        <button type="submit" className="btn-primary mt-5 w-full justify-center" disabled={submitting || busy}>
          {(submitting || busy) && <Spinner />} Завершити та відкрити каталог
        </button>
      </form>
    </div>
  );
}
