import { useEffect, useState } from "react";
import { Cloud } from "lucide-react";
import type { CloudApplication } from "@/shared/platform/cloudServices";
import type { CloudCatalogState } from "./useCloudCatalog";

type Props = {
  app: CloudApplication;
  brand: CloudCatalogState["brand"];
  className?: string;
};

export default function CloudBrand({ app, brand, className = "size-8" }: Props) {
  const [image, setImage] = useState<{ key: string; src: string }>();
  const { appId, iconKey } = app;
  useEffect(() => {
    if (!iconKey) return;
    let active = true;
    void brand(appId).then(src => {
      if (active && src) setImage({ key: iconKey, src });
    }).catch(() => { if (active) setImage(undefined); });
    return () => { active = false; };
  }, [brand, appId, iconKey]);

  return image && image.key === iconKey ? (
    <img src={image.src} alt="" className={`${className} rounded-[22%] object-contain`} onError={() => setImage(undefined)} />
  ) : (
    <Cloud aria-hidden className={`${className} rounded-lg bg-surface-secondary p-1 text-text-secondary`} />
  );
}
