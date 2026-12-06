import { workerApi } from "../../api";
import { useState, useRef, useEffect, type FormEvent } from "react";
import { Camera, CheckCircle2, Loader2, Package, ScanBarcode, Search, XCircle } from "lucide-react";
import { Spinner } from "../../components";

type BarcodeDetectorConstructor = new (options: { formats: string[] }) => {
  detect(image: ImageData): Promise<{ rawValue: string }[]>;
};

export function WorkerScanner() {
  const [barcode, setBarcode] = useState("");
  const [result, setResult] = useState<{ product?: any; error?: string } | null>(null);
  const [loading, setLoading] = useState(false);
  const [scanning, setScanning] = useState(false);
  const videoRef = useRef<HTMLVideoElement>(null);
  const streamRef = useRef<MediaStream | null>(null);

  useEffect(() => {
    return () => {
      if (streamRef.current) {
        streamRef.current.getTracks().forEach(t => t.stop());
      }
    };
  }, []);

  async function startCamera() {
    try {
      const stream = await navigator.mediaDevices.getUserMedia({ video: { facingMode: "environment" } });
      streamRef.current = stream;
      if (videoRef.current) {
        videoRef.current.srcObject = stream;
        await videoRef.current.play();
        setScanning(true);
        scanLoop();
      }
    } catch {
      stopCamera();
      setResult({ error: "Не вдалося отримати доступ до камери" });
    }
  }

  function stopCamera() {
    if (streamRef.current) {
      streamRef.current.getTracks().forEach(t => t.stop());
      streamRef.current = null;
    }
    setScanning(false);
  }

  async function scanLoop() {
    if (!streamRef.current || !videoRef.current) return;
    const video = videoRef.current;
    if (video.readyState === video.HAVE_ENOUGH_DATA) {
      try {
        const canvas = document.createElement("canvas");
        canvas.width = video.videoWidth;
        canvas.height = video.videoHeight;
        const ctx = canvas.getContext("2d");
        if (ctx) {
          ctx.drawImage(video, 0, 0);
          const imageData = ctx.getImageData(0, 0, canvas.width, canvas.height);
          const code = await scanBarcode(imageData);
          if (code) {
            stopCamera();
            await handleScan(code);
            return;
          }
        }
      } catch {
        // ignore
      }
    }
    requestAnimationFrame(scanLoop);
  }

  async function scanBarcode(imageData: ImageData): Promise<string | null> {
    const { BarcodeDetector } = window as Window & { BarcodeDetector?: BarcodeDetectorConstructor };
    if (BarcodeDetector) {
      try {
        const detector = new BarcodeDetector({ formats: ["ean_13", "ean_8", "upc_a", "upc_e", "code_128", "code_39", "qr_code"] });
        const barcodes = await detector.detect(imageData);
        if (barcodes.length > 0) return barcodes[0].rawValue;
      } catch {
        // fallback
      }
    }
    return null;
  }

  async function handleScan(code: string) {
    setLoading(true);
    setResult(null);
    try {
      const data = await workerApi.scan(code);
      setResult(data.found && data.type === "product"
        ? { product: data.data }
        : { error: "Товар не знайдено" });
    } catch (err) {
      setResult({ error: (err as Error).message });
    } finally {
      setLoading(false);
    }
  }

  async function handleManualSubmit(event: FormEvent) {
    event.preventDefault();
    if (!barcode.trim()) return;
    await handleScan(barcode.trim());
  }

  return (
    <div className="space-y-6 max-w-2xl">
      <div>
        <h1 className="text-2xl font-bold">Сканер штрих-кодів</h1>
        <p className="text-slate-400">Скануйте штрих-коди для швидкого пошуку товарів</p>
      </div>

      <div className="panel bg-slate-800/50 border-slate-700 p-6 space-y-4">
        <div className="flex gap-3">
          <button
            onClick={scanning ? stopCamera : startCamera}
            className="btn-secondary flex-1 justify-center"
            disabled={loading}
          >
            {scanning ? <XCircle size={18} className="mr-2" /> : <Camera size={18} className="mr-2" />}
            {scanning ? "Зупинити камеру" : "Увімкнути камеру"}
          </button>
        </div>

          <div hidden={!scanning} className="relative aspect-video rounded-lg overflow-hidden bg-slate-900">
            <video ref={videoRef} className="w-full h-full object-cover" playsInline muted />
            <div className="absolute inset-0 flex items-center justify-center pointer-events-none">
              <div className="w-48 h-24 border-2 border-cyan-400 rounded relative">
                <div className="absolute -top-2 -left-2 w-4 h-4 border-t-2 border-l-2 border-cyan-400" />
                <div className="absolute -top-2 -right-2 w-4 h-4 border-t-2 border-r-2 border-cyan-400" />
                <div className="absolute -bottom-2 -left-2 w-4 h-4 border-b-2 border-l-2 border-cyan-400" />
                <div className="absolute -bottom-2 -right-2 w-4 h-4 border-b-2 border-r-2 border-cyan-400" />
              </div>
            </div>
          </div>

        <form onSubmit={handleManualSubmit} className="flex gap-2">
          <input
            type="text"
            className="input flex-1 bg-slate-700 border-slate-600 text-white font-mono text-lg"
            value={barcode}
            onChange={(e) => setBarcode(e.target.value)}
            placeholder="Введіть штрих-код вручну…"
            autoFocus
            disabled={loading}
          />
          <button type="submit" className="btn-primary" disabled={loading || !barcode.trim()}>
            {loading ? <Loader2 size={18} className="animate-spin" /> : <Search size={18} />}
          </button>
        </form>

        {result?.error && (
          <div className="p-3 rounded bg-red-500/20 border border-red-500/30 text-red-300 flex items-center gap-2">
            <XCircle size={16} /> {result.error}
          </div>
        )}
        {result?.product && (
          <div className="p-4 rounded bg-emerald-500/20 border border-emerald-500/30 space-y-3 animate-fade-in">
            <div className="flex items-center gap-3">
              <div className="w-16 h-16 rounded bg-slate-700 flex items-center justify-center flex-shrink-0">
                {result.product.image_url ? <img src={result.product.image_url} alt="" className="w-full h-full object-cover rounded" /> : <Package size={32} className="text-slate-500" />}
              </div>
              <div>
                <h3 className="font-semibold">{result.product.name}</h3>
                <p className="text-sm text-slate-400 font-mono">{result.product.sku}</p>
              </div>
            </div>
            <div className="grid sm:grid-cols-3 gap-4 text-sm">
              <div><span className="text-slate-400">Ціна:</span> <span className="font-medium ml-2">{result.product.price?.toLocaleString("uk-UA")} грн</span></div>
              <div><span className="text-slate-400">Склад:</span> <span className={`font-medium ml-2 ${result.product.stock_quantity === 0 ? "text-red-400" : result.product.stock_quantity < 10 ? "text-amber-400" : "text-emerald-400"}`}>{result.product.stock_quantity ?? "—"}</span></div>
              <div><span className="text-slate-400">Статус:</span> <span className="font-medium ml-2 capitalize">{result.product.status}</span></div>
            </div>
            <button onClick={() => setResult(null)} className="btn-secondary w-full justify-center">Сканувати ще</button>
          </div>
        )}
      </div>
    </div>
  );
}
