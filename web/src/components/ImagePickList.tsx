import { useEffect, useState } from 'react';
import { formatBytes } from '../lib/format';
import { saveFile } from '../lib/save-file';

interface ImagePickListProps {
  label: string;
  images: ReadonlyArray<{ file: File; /** 顯示在大小後面，例如停留的秒數。 */ note: string }>;
  /** 一張叫什麼：GIF 是「格」，截圖是「張」。 */
  unit: string;
  picked: ReadonlySet<number>;
  disabled: boolean;
  onPick: (picked: ReadonlySet<number>) => void;
}

/** 從影片或 GIF 拆出來的圖片，勾選要留下的。 */
export function ImagePickList({ label, images, unit, picked, disabled, onPick }: ImagePickListProps) {
  const [urls, setUrls] = useState<string[]>([]);
  useEffect(() => {
    const made = images.map(({ file }) => URL.createObjectURL(file));
    setUrls(made);
    return () => { for (const url of made) URL.revokeObjectURL(url); };
  }, [images]);
  const everything = picked.size === images.length;

  function toggle(index: number) {
    const next = new Set(picked);
    if (!next.delete(index)) next.add(index);
    onPick(next);
  }

  return (
    <section className="panel" aria-label={label}>
      <div className="list-tools">
        <strong>已選 {picked.size}／{images.length} 張</strong>
        {images.length > 1 && (
          <button type="button" className="btn btn--secondary" disabled={disabled} onClick={() => onPick(new Set(everything ? [] : images.keys()))}>
            {everything ? '取消全選' : '全選'}
          </button>
        )}
      </div>
      <ul className="pdf-pages">
        {images.map(({ file, note }, index) => (
          <li key={file.name} className={`pdf-page ${picked.has(index) ? 'pdf-page--picked' : ''}`}>
            <label className="pdf-page__pick">
              <span className="pdf-page__thumb">
                <span className="pdf-page__sheet">{urls[index] && <img src={urls[index]} alt="" loading="lazy" decoding="async" draggable={false} />}</span>
              </span>
              <span>
                <input type="checkbox" aria-label={`第 ${index + 1} ${unit}`} checked={picked.has(index)} disabled={disabled} onChange={() => toggle(index)} />
                第 {index + 1} {unit}
              </span>
            </label>
            <span className="pdf-page__name">
              <span>{formatBytes(file.size)} · {note}</span>
            </span>
            {images.length > 1 && <button type="button" className="btn btn--secondary" aria-label={`下載第 ${index + 1} ${unit}`} onClick={() => saveFile(file)}>下載</button>}
          </li>
        ))}
      </ul>
    </section>
  );
}
