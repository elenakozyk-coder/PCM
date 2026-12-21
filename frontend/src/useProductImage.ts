import { useEffect, useState } from "react";
import { extractAssetId, imageKey, imageStorageService, isPrivatePhoto } from "./imageStorageService";

export function useProductImage(url?: string | null, productId?: string) {
  const [resolved, setResolved] = useState<{ url: string; dataUrl?: string }>();
  useEffect(() => {
    if (!url || !isPrivatePhoto(url)) return;
    let active = true;
    const load = async () => {
      const direct = await imageStorageService.get(url);
      if (direct) return direct;
      const asset = productId ? extractAssetId(url) : null;
      return asset ? imageStorageService.get(imageKey(productId!, asset)) : undefined;
    };
    void load().then((image) => {
      if (active) setResolved({ url, dataUrl: image?.dataUrl });
    }).catch(() => {
      if (active) setResolved({ url });
    });
    return () => { active = false; };
  }, [url, productId]);
  if (url && isPrivatePhoto(url) && resolved?.url !== url) return undefined;
  return (resolved?.url === url ? resolved?.dataUrl : undefined) || url;
}
