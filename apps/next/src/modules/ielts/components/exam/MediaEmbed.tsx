import type { FC } from 'react';
import { extractMediaEmbedInfo } from '../../utils/mediaUploader';

interface MediaEmbedProps {
  imageUrl?: string;
  imageUrls?: string[];
  videoUrl?: string;
  alt?: string;
  className?: string;
}

export const MediaEmbed: FC<MediaEmbedProps> = ({
  imageUrl,
  imageUrls,
  videoUrl,
  alt = 'Exam visual reference',
  className = '',
}) => {
  const rawImages =
    imageUrls && imageUrls.length > 0
      ? imageUrls
      : imageUrl
        ? [imageUrl]
        : [];
  const imageInfos = rawImages
    .map((u) => extractMediaEmbedInfo(u, 'image'))
    .filter((info): info is NonNullable<typeof info> => Boolean(info));
  const videoInfo = videoUrl ? extractMediaEmbedInfo(videoUrl, 'video') : null;

  if (imageInfos.length === 0 && !videoInfo) return null;

  return (
    <div className={`space-y-3 ${className}`}>
      {imageInfos.map((info, idx) => (
        <div
          key={`${info.embedUrl}-${idx}`}
          className="rounded-xl border border-gray-200 bg-slate-50 p-2.5 flex justify-center overflow-hidden"
        >
          <a
            href={info.embedUrl}
            target="_blank"
            rel="noopener noreferrer"
            className="block max-w-full cursor-zoom-in"
            title="Open full-size image in a new tab"
          >
            <img
              src={info.embedUrl}
              alt={imageInfos.length > 1 ? `${alt} (${idx + 1})` : alt}
              className="max-h-[540px] w-auto max-w-full object-contain rounded-lg"
              loading="lazy"
            />
          </a>
        </div>
      ))}

      {videoInfo && videoInfo.kind === 'youtube' && (
        <div className="rounded-xl border border-gray-200 overflow-hidden bg-black aspect-video w-full">
          <iframe
            src={videoInfo.embedUrl}
            title={alt}
            className="w-full h-full"
            allow="accelerometer; autoplay; clipboard-write; encrypted-media; gyroscope; picture-in-picture"
            allowFullScreen
          />
        </div>
      )}

      {videoInfo && videoInfo.kind !== 'youtube' && (
        <div className="rounded-xl border border-gray-200 overflow-hidden bg-black">
          <video
            src={videoInfo.embedUrl}
            controls
            preload="metadata"
            className="w-full max-h-96"
          />
        </div>
      )}
    </div>
  );
};
