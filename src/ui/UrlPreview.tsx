import { useEffect, useState } from "preact/hooks";
import { extractPreviewUrls, fetchUrlPreview, type UrlPreviewData } from "./url-preview";

/** One linkbox card (official linkbox-module form). */
function UrlPreviewCard({ url }: { url: string }) {
  const [data, setData] = useState<UrlPreviewData | null>(null);
  const [imageOk, setImageOk] = useState(false);
  useEffect(() => {
    let alive = true;
    void fetchUrlPreview(url).then((d) => { if (alive) setData(d); });
    return () => { alive = false; };
  }, [url]);
  useEffect(() => {
    if (!data?.image) return;
    const img = new Image();
    img.onload = () => setImageOk(true);
    img.src = data.image;
    return () => { img.onload = null; setImageOk(false); };
  }, [data?.image]);
  if (!data) return null;
  return (
    <a
      class="linkbox url-preview-card"
      href={data.url}
      target="_blank"
      rel="noopener noreferrer"
      onClick={(e) => e.stopPropagation()}
    >
      <span class="linkbox-info">
        <strong class="linkbox-title">{data.title}</strong>
        {data.description && <span class="linkbox-description">{data.description}</span>}
      </span>
      {imageOk && data.image && (
        <span class="linkbox-thumbnail">
          <img src={data.image} class="linkbox-image" loading="lazy" alt="" draggable={false} referrerPolicy="no-referrer" />
        </span>
      )}
    </a>
  );
}

/** Preview cards for the URLs in a text message (max 5). */
export function UrlPreviewList({ text }: { text: string }) {
  const urls = extractPreviewUrls(text);
  if (!urls.length) return null;
  return (
    <span class="url-preview-list">
      {urls.map((url) => <UrlPreviewCard key={url} url={url} />)}
    </span>
  );
}
