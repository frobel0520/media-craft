import { useEffect, useLayoutEffect, useRef, useState, type CSSProperties, type KeyboardEvent, type PointerEvent } from 'react';
import { COLOR_FORMATS, formatColor, hexOf, type ColorFormat, type Rgb } from '../lib/color';
import { findPalette, type PaletteColor } from '../lib/palette';
import { RETOUCH_MAX_BYTES } from '../lib/retouch-canvas';
import type { Point } from '../lib/retouch';
import { ActionBar } from './ActionBar';
import { FilePicker } from './FilePicker';
import { pointAt, usePhoto } from './usePhoto';

/** 放大鏡一邊看得到幾個像素；單數，正中間才是指到的那一個。 */
const LENS = 11;
const PALETTE_SIDE = 256;
const SAMPLES = [{ value: 1, label: '指到的那一點' }, { value: 5, label: '附近的平均' }] as const;
const KEYS: Record<string, [number, number]> = { ArrowLeft: [-1, 0], ArrowRight: [1, 0], ArrowUp: [0, -1], ArrowDown: [0, 1] };

interface Probe {
  /** 原圖上的第幾個像素。 */
  at: Point;
  client: Point;
  touch: boolean;
  /** 透明的地方是 null。 */
  rgb: Rgb | null;
}

/** 正中間幾個像素的平均；透明的不算。 */
function average({ data }: ImageData, side: number): Rgb | null {
  const sum = [0, 0, 0];
  let count = 0;
  const from = (LENS - side) / 2;
  for (let y = from; y < from + side; y++) {
    for (let x = from; x < from + side; x++) {
      const at = (y * LENS + x) * 4;
      if (data[at + 3] < 128) continue;
      count++;
      for (let channel = 0; channel < 3; channel++) sum[channel] += data[at + channel];
    }
  }
  return count ? sum.map((value) => Math.round(value / count)) as unknown as Rgb : null;
}

/** 點圖片查色碼，並自動列出主要顏色。 */
export default function ColorsWorkbench() {
  const canvas = useRef<HTMLCanvasElement>(null);
  const lens = useRef<HTMLCanvasElement>(null);
  const [palette, setPalette] = useState<PaletteColor[]>([]);
  const [picked, setPicked] = useState<Rgb[]>([]);
  const [probe, setProbe] = useState<Probe | null>(null);
  const [side, setSide] = useState<number>(1);
  const [format, setFormat] = useState<ColorFormat>('hex');
  const [note, setNote] = useState('');
  const { photo, busy, error, load } = usePhoto(canvas, () => {
    setPicked([]);
    setProbe(null);
    setNote('');
  });

  useLayoutEffect(() => {
    if (!photo) return;
    canvas.current?.getContext('2d')?.drawImage(photo.preview, 0, 0);
    const scale = Math.min(1, PALETTE_SIDE / Math.max(photo.width, photo.height));
    const small = document.createElement('canvas');
    small.width = Math.max(1, Math.round(photo.width * scale));
    small.height = Math.max(1, Math.round(photo.height * scale));
    const context = small.getContext('2d', { willReadFrequently: true });
    if (!context) return;
    // 不混色，才會剛好是圖片裡原本的顏色。
    context.imageSmoothingEnabled = false;
    context.drawImage(photo.bitmap, 0, 0, small.width, small.height);
    setPalette(findPalette(context.getImageData(0, 0, small.width, small.height).data));
  }, [photo]);

  // 頁面捲動後，放大鏡就不在指到的位置了。
  useEffect(() => {
    if (!probe) return;
    const hide = () => setProbe(null);
    window.addEventListener('scroll', hide, { capture: true, passive: true });
    return () => window.removeEventListener('scroll', hide, { capture: true });
  }, [!probe]);

  function look(at: Point, client: Point, touch: boolean): Probe | null {
    const context = lens.current?.getContext('2d', { willReadFrequently: true });
    if (!photo || !context) return null;
    const x = Math.min(photo.width - 1, Math.max(0, Math.floor(at.x)));
    const y = Math.min(photo.height - 1, Math.max(0, Math.floor(at.y)));
    const half = (LENS - 1) / 2;
    context.imageSmoothingEnabled = false;
    context.clearRect(0, 0, LENS, LENS);
    context.drawImage(photo.bitmap, x - half, y - half, LENS, LENS, 0, 0, LENS, LENS);
    const next = { at: { x, y }, client, touch, rgb: average(context.getImageData(0, 0, LENS, LENS), side) };
    setProbe(next);
    return next;
  }

  function pick(from: Probe | null) {
    if (!from) return;
    const { rgb } = from;
    if (!rgb) {
      setNote('這裡是透明的，沒有顏色');
      return;
    }
    setNote(`選了 ${formatColor(rgb, format)}`);
    setPicked((before) => (before.some((each) => hexOf(each) === hexOf(rgb)) ? before : [...before, rgb]));
  }

  const follow = (event: PointerEvent<HTMLCanvasElement>) => (
    photo && look(pointAt(event, event.currentTarget, photo), { x: event.clientX, y: event.clientY }, event.pointerType !== 'mouse')
  );

  function onKeyDown(event: KeyboardEvent<HTMLCanvasElement>) {
    if (!photo) return;
    const move = KEYS[event.key];
    const { x, y } = probe?.at ?? { x: Math.floor(photo.width / 2), y: Math.floor(photo.height / 2) };
    if (!move && event.key !== 'Enter' && event.key !== ' ') return;
    event.preventDefault();
    const step = event.shiftKey ? 10 : 1;
    const at = { x: Math.min(photo.width - 1, Math.max(0, x + (move?.[0] ?? 0) * step)), y: Math.min(photo.height - 1, Math.max(0, y + (move?.[1] ?? 0) * step)) };
    const shown = event.currentTarget.getBoundingClientRect();
    const next = look(at, { x: shown.left + ((at.x + 0.5) / photo.width) * shown.width, y: shown.top + ((at.y + 0.5) / photo.height) * shown.height }, false);
    if (move) setNote(next?.rgb ? formatColor(next.rgb, format) : '這裡是透明的');
    else pick(next);
  }

  async function copy(colors: readonly Rgb[]) {
    const codes = colors.map((rgb) => formatColor(rgb, format));
    try {
      await navigator.clipboard.writeText(codes.join('\n'));
      setNote(codes.length > 1 ? `已複製 ${codes.length} 個色碼` : `已複製 ${codes[0]}`);
    } catch {
      setNote('瀏覽器不允許複製，請直接選取色碼');
    }
  }

  const row = (rgb: Rgb, detail: string, onRemove?: () => void) => {
    const code = formatColor(rgb, format);
    return (
      <li key={hexOf(rgb)}>
        <span className="color-list__swatch" style={{ background: hexOf(rgb) }} aria-hidden="true" />
        <span className="color-list__code"><code>{code}</code>{detail && <span className="muted">{detail}</span>}</span>
        <button type="button" className="btn btn--secondary btn--compact" aria-label={`複製 ${code}`} onClick={() => void copy([rgb])}>複製</button>
        {onRemove && <button type="button" className="btn btn--ghost btn--compact" aria-label={`移除 ${code}`} onClick={onRemove}>移除</button>}
      </li>
    );
  };
  const main = palette.map(({ rgb }) => rgb);
  const all = picked.length ? picked : main;

  return (
    <>
      <section className="hero">
        <h1 className="hero__title">查圖片色碼</h1>
        <p className="hero__desc">點一下圖片就知道是什麼顏色，也會自動找出主要顏色。檔案不會離開你的裝置。</p>
      </section>
      <FilePicker what="圖片" accept=".jpg,.jpeg,.png,.webp,image/jpeg,image/png,image/webp" formats="JPEG、PNG、WebP"
        limits="最大 20 MB、2,400 萬像素" maxBytes={RETOUCH_MAX_BYTES}
        disabled={busy !== null} current={photo?.name} onFiles={([file]) => void load(file)} />
      <section className="panel retouch-panel" aria-label="圖片" hidden={!photo}>
        <div className="retouch-viewport colors-viewport">
          <div className="retouch-stage" style={photo ? { '--photo-ratio': photo.width / photo.height } as CSSProperties : undefined}>
            <canvas ref={canvas} className="retouch-image colors-image" tabIndex={0} role="application" aria-label="圖片，用方向鍵移動，按 Enter 選取顏色"
              onPointerDown={(event) => {
                if (event.button !== 0) return;
                event.currentTarget.setPointerCapture(event.pointerId);
                follow(event);
              }}
              onPointerMove={follow}
              onPointerUp={(event) => {
                if (event.button !== 0) return;
                pick(follow(event));
                if (event.pointerType !== 'mouse') setProbe(null);
              }}
              onPointerCancel={() => setProbe(null)} onPointerLeave={() => setProbe(null)} onBlur={() => setProbe(null)} onKeyDown={onKeyDown} />
          </div>
        </div>
        <div className="colors-lens" hidden={!probe} aria-hidden="true" style={probe ? {
          left: probe.client.x, top: probe.client.y, '--gap': probe.touch ? '56px' : '20px',
          '--side': probe.client.x > window.innerWidth / 2 ? -1 : 0, '--up': probe.client.y > 220 ? -1 : 0,
        } as CSSProperties : undefined}>
          <div className="colors-lens__view" style={{ '--sample': side / LENS } as CSSProperties}><canvas ref={lens} width={LENS} height={LENS} /></div>
          <span><i style={{ background: probe?.rgb ? hexOf(probe.rgb) : 'transparent' }} />{probe?.rgb ? hexOf(probe.rgb) : '透明'}</span>
        </div>
      </section>
      {photo && (
        <section className="panel" aria-label="色碼">
          <div className="field-grid colors-settings">
            <label className="field">
              <span className="field__label">色碼格式</span>
              <select className="field__input" value={format} onChange={(event) => {
                setFormat(event.currentTarget.value as ColorFormat);
                setNote('');
              }}>
                {COLOR_FORMATS.map(({ id, label }) => <option key={id} value={id}>{label}</option>)}
              </select>
            </label>
            <label className="field">
              <span className="field__label">取色範圍</span>
              <select className="field__input" value={side} onChange={(event) => setSide(Number(event.currentTarget.value))}>
                {SAMPLES.map(({ value, label }) => <option key={value} value={value}>{label}</option>)}
              </select>
            </label>
          </div>
          <div className="colors-heading">
            <h2>選過的顏色</h2>
            {picked.length > 0 && <button type="button" className="btn btn--ghost btn--compact" onClick={() => {
              setPicked([]);
              setNote('');
            }}>清空</button>}
          </div>
          {picked.length ? (
            <ul className="color-list" aria-label="選過的顏色">
              {picked.map((rgb) => row(rgb, '', () => {
                setPicked(picked.filter((each) => each !== rgb));
                setNote('');
              }))}
            </ul>
          ) : <p className="field__hint">在圖片上點一下，就會加到這裡。照片的顏色有雜點，「取色範圍」選「附近的平均」比較準。用鍵盤時，先選到圖片，再用方向鍵與 Enter。</p>}
          {main.length > 0 && (
            <>
              <div className="colors-heading"><h2>主要顏色</h2></div>
              <ul className="color-list" aria-label="主要顏色">
                {palette.map(({ rgb, share }) => row(rgb, share < 0.01 ? '不到 1%' : `約 ${Math.round(share * 100)}%`))}
              </ul>
            </>
          )}
        </section>
      )}
      {photo || busy ? (
        <ActionBar error={error} status={busy ? '正在開啟圖片…' : note || (picked.length ? `選了 ${picked.length} 個顏色` : '在圖片上點一下選顏色')}>
          <button type="button" className="btn btn--primary" disabled={!all.length || busy !== null} onClick={() => void copy(all)}>
            {picked.length ? `複製選過的 ${picked.length} 色` : '複製主要顏色'}
          </button>
        </ActionBar>
      ) : error && <p role="alert" className="alert alert--error">{error}</p>}
    </>
  );
}
