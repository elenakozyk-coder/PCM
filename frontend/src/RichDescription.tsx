import { useEffect, useRef } from "react";
import { EditorContent, useEditor } from "@tiptap/react";
import StarterKit from "@tiptap/starter-kit";
import DOMPurify from "dompurify";
import { Bold, Italic, List, ListOrdered, Undo2, Redo2 } from "lucide-react";

export function safeRichHtml(value: string) {
  return DOMPurify.sanitize(value, {
    ALLOWED_TAGS: [
      "p",
      "br",
      "strong",
      "b",
      "em",
      "i",
      "u",
      "s",
      "ul",
      "ol",
      "li",
      "h2",
      "h3",
      "blockquote",
      "a",
    ],
    ALLOWED_ATTR: ["href", "title"],
    ALLOW_DATA_ATTR: false,
    ALLOWED_URI_REGEXP: /^https?:/i,
  });
}
export function RichDescription({
  value,
  label,
  disabled,
  onChange,
}: {
  value: string;
  label: string;
  disabled: boolean;
  onChange: (html: string, text: string) => void;
}) {
  const callback = useRef(onChange);
  callback.current = onChange;
  const editor = useEditor({
    extensions: [
      StarterKit.configure({
        code: false,
        codeBlock: false,
        horizontalRule: false,
        heading: { levels: [2, 3] },
        link: { openOnClick: false, autolink: false },
      }),
    ],
    content: safeRichHtml(value),
    editable: !disabled,
    editorProps: {
      attributes: {
        "data-field": "description",
        role: "textbox",
        "aria-label": label,
        "aria-multiline": "true",
        class: "rich-description",
      },
    },
    onUpdate: ({ editor }) =>
      callback.current(
        editor.getHTML(),
        editor.getText({ blockSeparator: "\n\n" }),
      ),
  });
  useEffect(() => {
    if (editor && editor.getHTML() !== safeRichHtml(value))
      editor.commands.setContent(safeRichHtml(value), { emitUpdate: false });
  }, [editor, value]);
  useEffect(() => {
    editor?.setEditable(!disabled);
  }, [editor, disabled]);
  if (!editor) return null;
  const controls = [
    {
      label: "Жирний",
      Icon: Bold,
      action: () => editor.chain().focus().toggleBold().run(),
      active: editor.isActive("bold"),
    },
    {
      label: "Курсив",
      Icon: Italic,
      action: () => editor.chain().focus().toggleItalic().run(),
      active: editor.isActive("italic"),
    },
    {
      label: "Маркований список",
      Icon: List,
      action: () => editor.chain().focus().toggleBulletList().run(),
      active: editor.isActive("bulletList"),
    },
    {
      label: "Нумерований список",
      Icon: ListOrdered,
      action: () => editor.chain().focus().toggleOrderedList().run(),
      active: editor.isActive("orderedList"),
    },
    {
      label: "Скасувати зміну",
      Icon: Undo2,
      action: () => editor.chain().focus().undo().run(),
      active: false,
    },
    {
      label: "Повторити зміну",
      Icon: Redo2,
      action: () => editor.chain().focus().redo().run(),
      active: false,
    },
  ];
  return (
    <div className="rich-description rounded-xl border border-slate-200 dark:border-slate-700 overflow-hidden">
      <div
        role="toolbar"
        aria-label={`Форматування ${label}`}
        className="flex gap-1 p-2 border-b border-slate-200 dark:border-slate-700 bg-slate-50 dark:bg-slate-900"
      >
        {controls.map(({ label, Icon, action, active }) => (
          <button
            key={label}
            type="button"
            aria-label={label}
            aria-pressed={active}
            className={`icon-btn ${active ? "text-brand bg-emerald-100 dark:bg-emerald-950" : "text-muted"}`}
            disabled={disabled}
            onClick={action}
          >
            <Icon size={16} />
          </button>
        ))}
      </div>
      <EditorContent editor={editor} />
      <p className="text-[10px] text-muted px-4 py-2 border-t border-slate-200 dark:border-slate-700">
        Форматування зберігається · до 4000 символів тексту
      </p>
    </div>
  );
}
