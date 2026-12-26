import { useEffect, useRef, useState } from 'react';
import { formatBytes } from '../lib/format';
import type { AlbumPhoto } from '../lib/photo-groups';
import { Modal } from './Modal';

/** 小圖也要放大到看得出差別。 */
const LEAST_LONG = 1600;

/** 一張一張放大看，換下一張時停在同一個位置，才看得出哪一張清楚。 */
export function PhotoGroupModal({ photos, dropped, onToggle, onClose }: {
  photos: readonly AlbumPhoto[]; dropped: ReadonlySet<number>; onToggle: (id: number, keep: boolean) => void; onClose: () => void;
}) {
  const [at, setAt] = useState(0);
  const [large, setLarge] = useState(false);
  const [url, setUrl] = useState('');
  const box = useRef<HTMLDivElement>(null);
  /** 畫面中間在照片的哪裡，0 到 1。 */
  const centre = useRef({ x: 0.5, y: 0.5 });
  const photo = photos[at]!;
  /** 放大時長邊都一樣長，小張的才看得出來比較糊。 */
  const long = Math.max(LEAST_LONG, ...photos.map(({ look }) => Math.max(look.width, look.height)));
  const move = (by: number) => setAt((at + by + photos.length) % photos.length);

  useEffect(() => {
    const next = URL.createObjectURL(photo.file);
    setUrl(next);
    return () => URL.revokeObjectURL(next);
  }, [photo.file]);

  function goBack() {
    const view = box.current;
    if (!view || !large) return;
    view.scrollLeft = centre.current.x * view.scrollWidth - view.clientWidth / 2;
    view.scrollTop = centre.current.y * view.scrollHeight - view.clientHeight / 2;
  }
  useEffect(goBack, [large]);

  return (
    <Modal title={`放大比較 ${at + 1}／${photos.length}`} subtitle={photo.file.name} closeLabel="關閉放大比較" onClose={onClose}>
      <div ref={box} className={`photo-view ${large ? 'photo-view--large' : ''}`} tabIndex={large ? 0 : -1}
        onScroll={({ currentTarget: view }) => {
          if (!large) return;
          centre.current = { x: (view.scrollLeft + view.clientWidth / 2) / view.scrollWidth, y: (view.scrollTop + view.clientHeight / 2) / view.scrollHeight };
        }}>
        {url && <img src={url} alt={photo.file.name} draggable={false} onLoad={goBack}
          style={large ? { width: (photo.look.width * long) / Math.max(photo.look.width, photo.look.height) } : undefined} onClick={(event) => {
          const area = event.currentTarget.getBoundingClientRect();
          centre.current = { x: (event.clientX - area.left) / area.width, y: (event.clientY - area.top) / area.height };
          setLarge(!large);
        }} />}
      </div>
      <p className="muted photo-view__note">{photo.look.width} × {photo.look.height}，{formatBytes(photo.file.size)}。點照片可以{large ? '縮回整張' : '放大'}。</p>
      <footer className="modal__foot">
        <label className="checkbox-row">
          <input type="checkbox" checked={!dropped.has(photo.id)} onChange={(event) => onToggle(photo.id, event.currentTarget.checked)} />
          留下這張
        </label>
        <button type="button" className="btn btn--secondary" onClick={() => move(-1)}>上一張</button>
        <button type="button" className="btn btn--primary" onClick={() => move(1)}>下一張</button>
      </footer>
    </Modal>
  );
}
