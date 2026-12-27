import { useState } from 'react';
import { PDF_ACCEPT } from '../lib/file-accept';
import { formatBytes } from '../lib/format';
import { PDF_STAMP_MAX_BYTES } from '../lib/pdf-limits';
import { SEAM_HEIGHT, SEAM_MOST, seamGroups, seamStrip, type SeamOptions } from '../lib/pdf-seam';
import type { Deliver } from '../lib/save-file';
import type { Signature, SignatureImage } from '../lib/signature';
import { ActionBar } from './ActionBar';
import { boxStyle } from './AdjustableBox';
import { ContinueButton } from './ContinueButton';
import { FilePicker } from './FilePicker';
import { NumberField } from './NumberField';
import { PdfPageStage } from './PdfPageStage';
import { usePdfEditor, type PdfSource } from './usePdfEditor';
import { useSignatureSource } from './useSignatureSource';

type Seal = Pick<Signature, 'name' | 'image' | 'versions'>;

const DEFAULTS: SeamOptions = { height: 4, level: 50, side: 'right', most: 10, fronts: false, inset: false };

/** 頁面錯開排好時看到的樣子：每一頁露出一條，合起來是完整的章。 */
function FannedPages({ image, count, side }: { image: SignatureImage; count: number; side: SeamOptions['side'] }) {
  const height = 100;
  const stamp = { width: (height * image.width) / image.height, height };
  const part = stamp.width / count;
  const page = { width: 90, height: height * 1.6 };
  const width = page.width + stamp.width;
  const top = (page.height - height) / 2;
  return (
    <svg className="pdf-seam__fan" viewBox={`-1 -1 ${width + 2} ${page.height + 2}`} role="img" aria-label={`${count} 頁錯開排好，合成完整的章`}>
      {Array.from({ length: count }, (_, index) => count - 1 - index).map((index) => (
        <rect key={index} x={side === 'right' ? 0 : stamp.width - (index + 1) * part} y={0} width={page.width + (index + 1) * part} height={page.height} />
      ))}
      <image href={image.url} x={side === 'right' ? page.width : 0} y={top} width={stamp.width} height={height} preserveAspectRatio="none" />
    </svg>
  );
}

/** 把一個章切成好幾份，蓋在每一頁的紙邊。 */
export function PdfSeam() {
  const editor = usePdfEditor();
  const { source, page, loading, saving, status, error, setError, touch } = editor;
  const [seal, setSeal] = useState<Seal | null>(null);
  const [options, setOptions] = useState(DEFAULTS);
  const input = useSignatureSource('印章圖', {
    onError: setError,
    onAdd(name, image, versions) {
      setSeal({ name, image, versions });
      // 簽名比印章寬，同樣的高度會大很多。
      change({ height: Number(Math.min(DEFAULTS.height, (DEFAULTS.height * 1.8) / (image.width / image.height)).toFixed(1)) });
    },
  });
  const busy = loading || saving || input.reading;
  const pageCount = source?.preview.pageCount ?? 0;
  const groups = seamGroups(pageCount, options);
  const group = groups.find((pages) => pages.includes(page));
  const ratio = seal ? seal.image.width / seal.image.height : 1;
  const missing = !source ? '' : !groups.length ? (options.fronts && pageCount > 1 ? '雙面列印只有一張紙，不需要騎縫章' : '只有一頁，不需要騎縫章')
    : !seal ? '先選印章圖，或手寫簽名' : '';
  const stamped = groups.flat().length;
  const summary = `${stamped} 頁${groups.length > 1 ? `，分成 ${groups.length} 個章` : '合成 1 個章'}`;

  function change(patch: Partial<SeamOptions>) {
    setOptions((before) => ({ ...before, ...patch }));
    touch();
  }

  function download({ file, preview }: PdfSource, deliver?: Deliver) {
    void editor.download({ file, preview }, { suffix: 'seam', failed: '無法蓋上騎縫章', done: `已下載，${summary}`, deliver },
      async () => ({ type: 'seam', file, image: await seal!.image.png.arrayBuffer(), options }));
  }

  return (
    <>
      <FilePicker what="PDF" accept={PDF_ACCEPT} formats="PDF" limits="最大 100 MB；不支援加密檔案" maxBytes={PDF_STAMP_MAX_BYTES}
        disabled={busy} current={source ? `${source.file.name}（${pageCount} 頁，${formatBytes(source.file.size)}）` : undefined}
        onFiles={([file]) => void editor.openFile(file)} />
      {source && (
        <section className="panel pdf-editor pdf-marks" aria-label="騎縫章" aria-busy={busy}>
          {input.dialogs}
          {source.preview.signed && <p className="alert alert--note">這份 PDF 已有數位簽章，蓋上騎縫章會讓原本的簽章失效。</p>}
          <div className="pdf-marks__settings">
            <div className="transform-toolbar">
              <button type="button" className="btn btn--secondary" disabled={busy} onClick={input.choose}>{seal ? '更換印章圖' : '選取印章圖'}</button>
              <button type="button" className="btn btn--secondary" disabled={busy} onClick={input.write}>手寫簽名</button>
            </div>
            {!seal ? <p className="field__hint">蓋在白紙上再拍照也可以，會自動去掉紙的部分。</p> : (
              <>
                {seal.versions && (
                  <label className="checkbox-row">
                    <input type="checkbox" disabled={busy} checked={seal.image === seal.versions.ink} onChange={(event) => {
                      setSeal({ ...seal, image: seal.versions![event.currentTarget.checked ? 'ink' : 'original'] });
                      touch();
                    }} />
                    去掉白紙，只留印章
                  </label>
                )}
                {group && (
                  <figure className="pdf-seam__together">
                    <figcaption className="field__label">第 {group[0] + 1} 到 {group.at(-1)! + 1} 頁{options.fronts ? '（奇數頁）' : ''}錯開排好時</figcaption>
                    <FannedPages image={seal.image} count={group.length} side={options.side} />
                  </figure>
                )}
                <div className="field-grid">
                  <NumberField id="pdf-seam-height" label="印章高度（公分）" value={options.height} {...SEAM_HEIGHT} decimals={1} disabled={busy}
                    onChange={(height) => change({ height })} />
                  <label className="field">
                    <span className="field__label">蓋在哪一邊</span>
                    <select className="field__input" value={options.side} disabled={busy}
                      onChange={(event) => change({ side: event.currentTarget.value as SeamOptions['side'] })}>
                      <option value="right">右邊</option>
                      <option value="left">左邊</option>
                    </select>
                  </label>
                  <label className="field">
                    <span className="field__label">上下的位置：{options.level}%</span>
                    <input type="range" min={0} max={100} value={options.level} disabled={busy} onChange={(event) => change({ level: Number(event.currentTarget.value) })} />
                  </label>
                  <NumberField id="pdf-seam-most" label="一個章最多分給幾頁" value={options.most} {...SEAM_MOST} disabled={busy}
                    hint="頁數更多時會蓋好幾個章" onChange={(most) => change({ most })} />
                </div>
                <label className="checkbox-row">
                  <input type="checkbox" disabled={busy} checked={options.fronts} onChange={(event) => change({ fronts: event.currentTarget.checked })} />
                  要雙面列印，只蓋在奇數頁
                </label>
                <label className="checkbox-row">
                  <input type="checkbox" disabled={busy} checked={options.inset} onChange={(event) => change({ inset: event.currentTarget.checked })} />
                  離紙邊 0.5 公分，列印時不會被切掉
                </label>
              </>
            )}
          </div>
          <div>
            <PdfPageStage preview={source.preview} page={page} disabled={busy} onPage={editor.setPage}>
              {({ width, height, scale }) => {
                if (!seal || !group) return null;
                const { strip, whole } = seamStrip({ width: width / scale, height: height / scale }, ratio, options, group.indexOf(page), group.length);
                return (
                  <div className="pdf-seam__strip" style={boxStyle(strip, { width: width / scale, height: height / scale })}>
                    <img src={seal.image.url} alt="" draggable={false} style={{ width: `${(whole.width / strip.width) * 100}%`, left: `${((whole.x - strip.x) / strip.width) * 100}%` }} />
                  </div>
                );
              }}
            </PdfPageStage>
            {seal && groups.length > 0 && !group && <p className="field__hint">這一頁是背面，不會蓋上章。</p>}
          </div>
          <p className="field__hint pdf-seam__note">這是把印章的圖放進文件，不是有憑證的數位簽章。對方指定要數位簽章時請勿使用。</p>
        </section>
      )}
      {source || busy ? (
        <ActionBar error={error} progress={editor.progress}
          status={loading ? '正在讀取 PDF…' : input.reading ? '正在讀取印章圖…' : saving ? '正在蓋上騎縫章…' : status || missing || `會蓋在 ${summary}`}>
          {saving && <button type="button" className="btn btn--secondary" onClick={editor.cancel}>取消</button>}
          {source && !missing && <ContinueButton disabled={busy} onUse={(deliver) => download(source, deliver)} />}
          {source && <button type="button" className="btn btn--primary" disabled={busy || !!missing} onClick={() => download(source)}>下載 PDF</button>}
        </ActionBar>
      ) : error && <p role="alert" className="alert alert--error">{error}</p>}
    </>
  );
}
