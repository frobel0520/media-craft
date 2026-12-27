import type { CSSProperties } from 'react';
import type { TextRun } from '../lib/pdf-blocks';
import type { FontKind, TextLook } from '../lib/pdf-looks';
import { centreOf, type Slide, type SlideText } from '../lib/pdf-slides';

/** 畫好的背景與照片；背景是同一個顏色時只有顏色。 */
export interface SlideUrls { background: { url: string } | { color: string }; photos: string[] }

const FAMILIES: Record<FontKind, string> = {
  sans: 'Arial, "Microsoft JhengHei", "PingFang TC", "Noto Sans TC", sans-serif', serif: '"Times New Roman", PMingLiU, "Songti TC", "Noto Serif TC", serif', mono: '"Courier New", MingLiU, monospace', kai: 'DFKai-SB, BiauKai, serif',
};
/** 投影片上的一點有多長；`--pt` 由外面照寬度算好。 */
const pt = (points: number) => `calc(${Math.round(points * 100) / 100} * var(--pt))`;

const lookOf = (look: TextLook): CSSProperties => ({
  fontSize: pt(look.raised ? look.size * 0.65 : look.size), fontFamily: `${look.face ? `"${look.face.replace(/^[A-Z]{6}\+/, '').replace(/[-,].*$|["\\]/g, '')}", ` : ''}${FAMILIES[look.font]}`, color: look.color,
  fontWeight: look.bold ? 700 : 400, fontStyle: look.italic ? 'italic' : undefined, textDecoration: [look.underline && 'underline', look.strike && 'line-through'].filter(Boolean).join(' ') || undefined,
  verticalAlign: look.raised ? (look.raised === 'super' ? 'super' : 'sub') : undefined,
});
const sizeOf = (runs: readonly TextRun[]) => Math.max(1, ...runs.map(({ look }) => look.size));

function TextView({ text }: { text: SlideText }) {
  const { turn, vertical, left, right, align, paragraphs } = text;
  let base = text.base;
  if (vertical) {
    return paragraphs.map(({ runs, step, left: indent }, index) => {
      if (index) base += step;
      const size = sizeOf(runs);
      const centre = centreOf({ turn, left, right }, base - size, base + size * 0.2);
      return (
        <p key={index} className="slide-page__column" style={{ left: pt(centre.x), top: pt(centre.y - (right - left) / 2 + indent), fontSize: pt(size), lineHeight: 1.2 }}>
          {runs.map((run, at) => <span key={at} style={lookOf(run.look)}>{run.text}</span>)}
        </p>
      );
    });
  }
  return (
    <div className="slide-page__box" style={{ left: 0, top: 0, transformOrigin: '0 0', transform: turn ? `rotate(${turn}deg)` : undefined }}>
      {paragraphs.map((paragraph, index) => {
        const { runs, bullet, hang, pitch, lines, step } = paragraph;
        if (index) base += step;
        const size = sizeOf(runs);
        const height = pitch ?? size * 1.2;
        const top = base - height / 2 - size * 0.36;
        if (pitch) base += pitch * (lines - 1);
        const number = !bullet && hang > 0 && runs[0]!.text.endsWith('\t');
        const slack = lines > 1 && align !== 'justify' ? size * 0.35 : 0;
        const indent = hang < 0 ? -hang : 0;
        const from = left + paragraph.left - (align === 'left' ? 0 : slack);
        return (
          <p key={index} style={{ left: pt(from), top: pt(top), width: pt(right - from + (align === 'right' ? 0 : slack)), fontSize: pt(size), lineHeight: pt(height), textAlign: align, textIndent: indent ? pt(indent) : undefined, letterSpacing: paragraph.fit ? pt(paragraph.fit) : undefined, whiteSpace: lines > 1 ? 'pre-wrap' : 'pre' }}>
            {(bullet || number) && <span className="slide-page__mark" style={{ left: pt(-hang), ...lookOf(runs[0]!.look), ...(bullet && { color: bullet.color, fontSize: pt(size * bullet.scale), fontWeight: 400 }) }}>{bullet ? bullet.mark : runs[0]!.text.trimEnd()}</span>}
            {(number ? runs.slice(1) : runs).map((run, at) => <span key={at} style={lookOf(run.look)}>{run.text}</span>)}
          </p>
        );
      })}
    </div>
  );
}

/** 一張投影片大概的樣子；字型與換行還是以 PowerPoint 為準。 */
export function SlideView({ slide, urls }: { slide: Slide; urls: SlideUrls | null }) {
  const { size, texts, photos } = slide;
  const background = urls && ('color' in urls.background ? { background: urls.background.color } : { backgroundImage: `url(${urls.background.url})` });
  return (
    <div className="slide-page__frame" style={{ '--width': size.width, '--height': size.height } as CSSProperties}>
      <div className="slide-page" role="img" aria-label={`第 ${slide.page + 1} 張投影片`} style={background ?? undefined}>
        {urls && photos.map((photo, index) => <img key={index} src={urls.photos[index]} alt="" style={{ left: pt(photo.left), top: pt(photo.top), width: pt(photo.right - photo.left), height: pt(photo.bottom - photo.top) }} />)}
        {urls && texts.map((text, index) => <TextView key={index} text={text} />)}
      </div>
    </div>
  );
}
