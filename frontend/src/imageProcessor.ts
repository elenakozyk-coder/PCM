export type CompressedImage = {
  dataUrl: string; // data:image/webp;base64,...
  fileName: string;
  sizeBytes: number;
  width: number;
  height: number;
};

const MAX_DIMENSION = 1200;
const QUALITY = 0.82;
const MAX_INPUT_SIZE = 15 * 1024 * 1024; // 15 MB

const supportedTypes = new Set([
  "image/jpeg",
  "image/png",
  "image/webp",
]);

export function validateImageFile(file: File): void {
  if (!supportedTypes.has(file.type)) {
    throw new Error(
      `«${file.name}»: підтримуються лише зображення JPG, PNG та WEBP.`,
    );
  }
  if (file.size > MAX_INPUT_SIZE) {
    throw new Error(
      `«${file.name}»: файл перевищує 15 МБ. Оберіть менше зображення.`,
    );
  }
}

function toDataUrl(blob: Blob): Promise<string> {
  return new Promise((resolve, reject) => {
    const reader = new FileReader();
    reader.onload = () => resolve(reader.result as string);
    reader.onerror = () => reject(reader.error || new Error("Не вдалося прочитати зображення"));
    reader.readAsDataURL(blob);
  });
}

export async function compressImageToDataUrl(file: File): Promise<CompressedImage> {
  validateImageFile(file);

  let bitmap: ImageBitmap | null = null;
  try {
    bitmap = await createImageBitmap(file);
    const scale = Math.min(1, MAX_DIMENSION / Math.max(bitmap.width, bitmap.height));
    const width = Math.max(1, Math.round(bitmap.width * scale));
    const height = Math.max(1, Math.round(bitmap.height * scale));

    const canvas = document.createElement("canvas");
    canvas.width = width;
    canvas.height = height;
    const context = canvas.getContext("2d");
    if (!context) {
      throw new Error("Браузер не підтримує обробку зображень");
    }
    context.fillStyle = "#fff";
    context.fillRect(0, 0, width, height);
    context.drawImage(bitmap, 0, 0, width, height);

    const encode = (type: string) => new Promise<Blob | null>((resolve) => canvas.toBlob(resolve, type, QUALITY));
    const webp = await encode("image/webp");
    const blob = webp?.type === "image/webp" ? webp : await encode("image/jpeg");
    if (!blob) {
      throw new Error("Не вдалося стиснути зображення");
    }

    const dataUrl = await toDataUrl(blob);
    return {
      dataUrl,
      fileName: file.name.replace(/\.[^.]+$/, "") + (blob.type === "image/webp" ? ".webp" : ".jpg"),
      sizeBytes: blob.size,
      width,
      height,
    };
  } catch {
    throw new Error(`Не вдалося обробити зображення «${file.name}»`);
  } finally {
    if (bitmap) bitmap.close();
  }
}
