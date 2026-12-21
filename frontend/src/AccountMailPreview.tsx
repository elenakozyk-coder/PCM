import { Link } from "react-router-dom";
import { Mail } from "lucide-react";
import { Modal } from "./components";

export function AccountMailPreview({ title, recipient, message, href, action, onClose }: {
  title: string; recipient: string; message: string; href: string; action: string; onClose: () => void;
}) {
  return (
    <Modal title={title} onClose={onClose}>
      <div className="space-y-4 rounded-xl border border-slate-200 p-4 dark:border-slate-700 sm:p-6">
        <p className="flex items-center gap-2 text-sm text-brand"><Mail size={18} /> Тестова пошта PCM</p>
        <p className="break-all text-sm text-muted">Одержувач {recipient}</p>
        <p className="leading-relaxed">{message}</p>
        <Link className="btn-primary" to={href} onClick={onClose}>{action}</Link>
      </div>
    </Modal>
  );
}
