// Collect balanced payloads without treating braces in JSON strings as delimiters.
function* candidates(text: string): Generator<string> {
  for (let start = 0; start < text.length; start++) {
    if (text[start] !== "{" && text[start] !== "[") continue;
    const stack: string[] = [];
    let quoted = false;
    let escaped = false;
    for (let end = start; end < text.length; end++) {
      const char = text[end];
      if (quoted) {
        if (escaped) escaped = false;
        else if (char === "\\") escaped = true;
        else if (char === '"') quoted = false;
      } else if (char === '"') {
        quoted = true;
      } else if (char === "{" || char === "[") {
        stack.push(char === "{" ? "}" : "]");
      } else if (char === "}" || char === "]") {
        if (stack.pop() !== char) break;
        if (!stack.length) {
          yield text.slice(start, end + 1);
          start = end;
          break;
        }
      }
    }
  }
}

function repair(candidate: string) {
  return candidate.replace(/"(?:\\[\s\S]|[^"\\])*"|,\s*(?=[}\]])/g, (part) => {
    if (part[0] === ",") return "";
    return part.replace(/\\[\s\S]|[\u0000-\u001f]/g, (char) =>
      char.length === 1 ? JSON.stringify(char).slice(1, -1) : char,
    );
  });
}

export function extractAndRepairJson<T>(rawContent: string, validate?: (value: unknown) => T): T {
  if (!rawContent?.trim()) throw new Error("Порожня відповідь від моделі OpenRouter.");
  const trimmed = rawContent.trim();
  const cleaned = /^[{\[]/.test(trimmed) ? trimmed : trimmed
    .replace(/<think\b[^>]*>[\s\S]*?<\/think>/gi, "")
    .trim();
  const fences = [...cleaned.matchAll(/```(?:json\b)?\s*([\s\S]*?)```/gi)].map((match) => match[1].trim());
  let validationError: unknown;
  for (const region of [...fences, cleaned]) {
    function* payloads() {
      yield region;
      yield* candidates(region);
    }
    for (const candidate of payloads()) {
      let value: unknown;
      try {
        value = JSON.parse(repair(candidate));
      } catch {
        continue;
      }
      if (!value || typeof value !== "object") continue;
      try {
        return validate ? validate(value) : value as T;
      } catch (cause) {
        validationError = cause;
      }
    }
  }
  if (validationError instanceof Error) throw validationError;
  throw new Error("OpenRouter повернув незавершений або некоректний JSON. Спробуйте іншу модель або збільште ліміт відповіді.");
}
