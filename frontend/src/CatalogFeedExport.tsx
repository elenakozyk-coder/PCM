import { useEffect, useRef, useState } from "react";
import { useSearchParams } from "react-router-dom";
import { Download } from "lucide-react";
import toast from "react-hot-toast";
import { fetchCatalog } from "./catalogApi";
import { Modal, Spinner } from "./components";
import { showError } from "./notices";
import { toProduct } from "./pcmProduct";
import type { MarketplaceId, Workspace } from "./types";
import { downloadXml, generateMarketplaceYmlFeed } from "./ymlFeedGenerator";

export function CatalogFeedExport({ workspace }: { workspace: Workspace }) {
  const [params] = useSearchParams();
  const section = useRef<HTMLElement>(null);
  const [preview, setPreview] = useState<ReturnType<typeof generateMarketplaceYmlFeed>>();
  const [busy, setBusy] = useState(false);
  const [marketplace, setMarketplace] = useState<MarketplaceId | "">("");
  useEffect(() => {
    if (params.get("section") === "feed") section.current?.scrollIntoView({ block: "start" });
  }, [params]);
  async function generate(showPreview: boolean) {
    setBusy(true);
    try {
      const cards = await fetchCatalog(workspace.id);
      const result = generateMarketplaceYmlFeed(cards.map(toProduct), {
        name: workspace.name, marketplace: marketplace || undefined,
      });
      if (showPreview) setPreview(result);
      else {
        downloadXml(result.xml);
        if (result.missingPublicPhotos.length) toast.error("У частини пропозицій немає публічних HTTPS-фото. Перевірте попередній перегляд.");
        else toast.success(`Прайс сформовано: ${result.exported} оферів`);
      }
    } catch (error) {
      showError(error);
    } finally {
      setBusy(false);
    }
  }
  return (
    <section className="panel mt-6 scroll-mt-24 space-y-3 p-5" ref={section}>
      <h2 className="font-semibold">Прайс-лист YML / XML</h2>
      <label className="field-label max-w-xs">Канал
        <select className="input" value={marketplace} onChange={(event) => setMarketplace(event.target.value as MarketplaceId | "")}>
          <option value="">Усі активні товари</option><option value="rozetka">Rozetka</option><option value="prom">Prom.ua</option><option value="monomarket">Monomarket</option>
        </select>
      </label>
      <div className="flex flex-wrap gap-2">
        <button type="button" className="btn-primary" disabled={busy} onClick={() => void generate(false)}>
          {busy ? <Spinner /> : <Download size={16} />} Завантажити YML / XML прайс
        </button>
        <button type="button" className="btn-secondary" disabled={busy} onClick={() => void generate(true)}>Попередній перегляд XML</button>
      </div>
      {preview && <Modal title="Попередній перегляд XML" wide onClose={() => setPreview(undefined)}>
        <p className="text-sm">Вивантажено активних оферів: {preview.exported}. Пропущено товарів: {preview.skipped}.</p>
        {!!preview.skippedTitles.length && <p className="mt-1 break-words text-xs text-muted">
          Пропущені (неактивні або без ціни): {preview.skippedTitles.slice(0, 5).join(", ")}{preview.skippedTitles.length > 5 ? ` та ще ${preview.skippedTitles.length - 5}` : ""}.
        </p>}
        {!!preview.missingPublicPhotos.length && <p className="mt-2 break-words text-sm text-amber-700 dark:text-amber-200">
          SKU без публічних HTTPS-фото: {preview.missingPublicPhotos.join(", ")}. Для імпорту в Rozetka додайте хоча б одне фото.
        </p>}
        <div className="my-3 flex flex-wrap gap-2">
          <button className="btn-secondary" onClick={() => void navigator.clipboard.writeText(preview.xml)
            .then(() => toast.success("XML скопійовано")).catch(showError)}>Копіювати XML</button>
          <button className="btn-primary" onClick={() => downloadXml(preview.xml)}>Завантажити XML</button>
        </div>
        <pre className="max-h-[50vh] overflow-auto whitespace-pre rounded-lg bg-slate-100 p-3 text-xs dark:bg-slate-900">{preview.xml}</pre>
      </Modal>}
    </section>
  );
}
