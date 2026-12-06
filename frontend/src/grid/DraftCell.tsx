import { useEffect, useId, useRef, useState } from "react";
import { AlertCircle, LoaderCircle } from "lucide-react";
import toast from "react-hot-toast";
import { deleteDraft, draftKey, readDraft, writeDraft } from "../storage";
import type { Card, User } from "../types";

export type EditableField = "title" | "description" | "price";
export type CellEditor = { commit: () => Promise<void> };
type Props = {
  card: Card;
  field: EditableField;
  user: User;
  onSave: (id: string, field: EditableField, value: string) => Promise<string>;
  register: (key: string, editor: CellEditor | null) => void;
  onDirty: (key: string, dirty: boolean) => void;
};

export function DraftCell({
  card,
  field,
  user,
  onSave,
  register,
  onDirty,
}: Props) {
  const key = draftKey(user.id, card.workspace_id, card.id, field);
  const errorId = useId();
  const [value, setValue] = useState(card[field] ?? "");
  const [dirty, setDirty] = useState(false);
  const [pending, setPending] = useState(false);
  const [error, setError] = useState("");
  const valueRef = useRef(value);
  const dirtyRef = useRef(false);
  const revision = useRef(0);
  const inFlight = useRef<Promise<void> | null>(null);
  const disk = useRef(Promise.resolve());
  const restoring = useRef(Promise.resolve());
  const current = useRef({ card, onSave, onDirty });
  current.current = { card, onSave, onDirty };

  function markDirty(next: boolean) {
    dirtyRef.current = next;
    setDirty(next);
    current.current.onDirty(key, next);
  }
  // Serialize IndexedDB writes so an old write cannot resurrect a saved draft.
  function persist(operation: () => Promise<unknown>) {
    disk.current = disk.current
      .then(operation)
      .then(() => {})
      .catch(() => {
        toast.error("Браузер не дозволив зберегти локальну чернетку");
      });
  }
  async function commit() {
    await restoring.current;
    if (inFlight.current) return inFlight.current;
    if (!dirtyRef.current) return;
    const snapshot = valueRef.current;
    const savedRevision = revision.current;
    setPending(true);
    setError("");
    const operation = (async () => {
      try {
        const saved = await current.current.onSave(card.id, field, snapshot);
        if (revision.current === savedRevision) {
          valueRef.current = saved;
          setValue(saved);
          markDirty(false);
          persist(() =>
            revision.current === savedRevision
              ? deleteDraft(key)
              : Promise.resolve(),
          );
        }
      } catch (cause) {
        setError((cause as Error).message);
        throw cause;
      } finally {
        setPending(false);
        inFlight.current = null;
      }
    })();
    inFlight.current = operation;
    return operation;
  }
  const commitRef = useRef(commit);
  commitRef.current = commit;
  useEffect(() => {
    register(key, { commit: () => commitRef.current() });
    let active = true;
    restoring.current = readDraft<string>(key)
      .then((saved) => {
        if (
          active &&
          revision.current === 0 &&
          saved !== undefined &&
          saved !== valueRef.current
        ) {
          valueRef.current = saved;
          setValue(saved);
          markDirty(true);
        }
      })
      .catch(() => {});
    return () => {
      active = false;
      register(key, null);
    };
  }, [key, register]);
  useEffect(() => {
    // A different cell may update the row version while this cell is being edited.
    if (!dirtyRef.current) {
      valueRef.current = card[field] ?? "";
      setValue(valueRef.current);
    }
  }, [card[field]]);

  const props = {
    value,
    readOnly: pending,
    "aria-busy": pending,
    "aria-invalid": Boolean(error),
    "aria-describedby": error ? errorId : undefined,
    onChange: (
      event: React.ChangeEvent<HTMLInputElement | HTMLTextAreaElement>,
    ) => {
      revision.current++;
      valueRef.current = event.target.value;
      setValue(event.target.value);
      setError("");
      markDirty(true);
      const next = event.target.value;
      persist(() => writeDraft(key, next));
    },
    onBlur: () => {
      void commit().catch((cause: Error) => toast.error(cause.message));
    },
    onKeyDown: (
      event: React.KeyboardEvent<HTMLInputElement | HTMLTextAreaElement>,
    ) => {
      if (event.nativeEvent.isComposing) return;
      if (event.key === "Escape") {
        event.preventDefault();
        event.stopPropagation();
        if (inFlight.current) return;
        revision.current++;
        valueRef.current = current.current.card[field] ?? "";
        setValue(valueRef.current);
        markDirty(false);
        setError("");
        persist(() => deleteDraft(key));
        event.currentTarget.blur();
      } else if (
        event.key === "Enter" &&
        field !== "description" &&
        !event.ctrlKey &&
        !event.metaKey
      ) {
        event.preventDefault();
        event.currentTarget.blur();
      }
    },
  };
  return (
    <div className="relative">
      {field === "description" ? (
        <textarea
          {...props}
          className={`grid-input resize-none h-14 ${dirty ? "dirty" : ""}`}
          aria-label={`Опис ${card.sku}`}
          maxLength={4000}
        />
      ) : (
        <input
          {...props}
          className={`grid-input ${field === "price" ? "text-right tabular-nums" : "font-medium"} ${dirty ? "dirty" : ""}`}
          aria-label={`${field === "price" ? "Ціна" : "Назва"} ${card.sku}`}
          inputMode={field === "price" ? "decimal" : undefined}
          maxLength={field === "title" ? 60 : 16}
        />
      )}
      {pending && (
        <LoaderCircle
          size={12}
          className="absolute right-1 top-1 animate-spin text-brand"
          aria-label="Зберігаємо комірку"
        />
      )}
      {error && (
        <p
          id={errorId}
          className="text-[10px] text-amber-700 dark:text-amber-400 px-2 flex gap-1 items-start"
        >
          <AlertCircle size={12} className="shrink-0" />
          {error}
        </p>
      )}
    </div>
  );
}
