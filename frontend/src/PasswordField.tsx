import { useId, useState } from "react";
import { Eye, EyeOff } from "lucide-react";

export function passwordError(value: string): string | null {
  if (value.length < 8 || !value.trim())
    return "Вкажіть пароль щонайменше з 8 символів";
  if (new TextEncoder().encode(value).length > 72)
    return "Пароль перевищує 72 байти UTF-8. Скоротіть його";
  return null;
}

export function PasswordField({
  label,
  value,
  onChange,
  autoComplete,
}: {
  label: string;
  value: string;
  onChange: (value: string) => void;
  autoComplete: "current-password" | "new-password";
}) {
  const [visible, setVisible] = useState(false);
  const id = useId();
  return (
    <div className="field-label">
      <label htmlFor={id}>{label}</label>
        <span className="relative block mt-2">
          <input
            id={id}
            className="input pr-12 w-full"
            type={visible ? "text" : "password"}
            required
            minLength={8}
            maxLength={72}
            autoComplete={autoComplete}
            value={value}
            onChange={(event) => onChange(event.target.value)}
          />
          <button
            type="button"
            className="absolute right-2 top-1/2 -translate-y-1/2 icon-btn text-muted"
            aria-label={`${visible ? "Приховати" : "Показати"}: ${label}`}
            aria-pressed={visible}
            onClick={() => setVisible((current) => !current)}
          >
            {visible ? <EyeOff size={17} /> : <Eye size={17} />}
          </button>
        </span>
    </div>
  );
}
