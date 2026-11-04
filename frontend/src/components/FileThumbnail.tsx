import { useEffect, useState } from 'react';
import { FileText } from 'lucide-react';

interface FileThumbnailProps {
  file:    File;
  size?:   number;
}

/**
 * Shows a real image preview for JPG/PNG files.
 * Shows a document icon for PDFs.
 * Uses URL.createObjectURL — memory is freed on unmount.
 */
export default function FileThumbnail({ file, size = 44 }: FileThumbnailProps) {
  const [src, setSrc] = useState<string | null>(null);

  const isImage = file.type === 'image/jpeg' || file.type === 'image/png';

  useEffect(() => {
    if (!isImage) return;
    const url = URL.createObjectURL(file);
    setSrc(url);
    return () => URL.revokeObjectURL(url);
  }, [file, isImage]);

  if (isImage && src) {
    return (
      <div
        style={{
          width: size, height: Math.round(size * 1.3),
          borderRadius: 4, overflow: 'hidden', flexShrink: 0,
          background: 'var(--border)',
        }}
      >
        <img src={src} alt={file.name} style={{ width:'100%', height:'100%', objectFit:'cover' }} />
      </div>
    );
  }

  // PDF icon
  return (
    <div
      style={{
        width: size, height: Math.round(size * 1.3),
        borderRadius: 4, flexShrink: 0,
        background: 'var(--primary-wash)',
        color: 'var(--primary)',
        display: 'flex', alignItems: 'center', justifyContent: 'center',
      }}
    >
      <FileText size={Math.round(size * 0.55)} />
    </div>
  );
}
