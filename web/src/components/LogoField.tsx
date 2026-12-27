import { useEffect, useRef, useState } from 'react';
import { errorMessage } from '../lib/error-message';
import { matchesAccept, sortFiles } from '../lib/file-accept';
import { isSvgFile } from '../lib/rasterize-svg';
import { decodeLogo, LOGO_ACCEPT, LOGO_MAX_BYTES } from '../lib/watermark';

export type Logo = { id: number; name: string; detail: string; bitmap: ImageBitmap };

let logoCount = 0;

/** 從選取的檔案裡挑出一張能用的圖片；沒有時 `file` 是 undefined。 */
export function sortLogo(files: File[]): { file: File | undefined; notice: string } {
  const { accepted: [file], notice } = sortFiles(files, {
    accepts: (candidate) => matchesAccept(candidate, LOGO_ACCEPT), formats: 'PNG、SVG、JPEG、WebP', multiple: false, maxBytes: LOGO_MAX_BYTES,
  });
  return { file, notice };
}

/** 讀不到時丟出可以直接顯示的說明。用完要關掉 `bitmap`。 */
export async function readLogo(file: File): Promise<Logo> {
  try {
    const bitmap = await decodeLogo(file);
    return { id: ++logoCount, name: file.name, detail: isSvgFile(file) ? '向量圖，放大也清晰' : `${bitmap.width} × ${bitmap.height}`, bitmap };
  } catch (failure) {
    throw new Error(`${file.name}：${errorMessage(failure, '無法讀取圖片')}`);
  }
}

/** 選一張圖片或商標。`onChange`：換了一張時。 */
export function useLogo(onChange?: () => void) {
  const [logo, setLogo] = useState<Logo | null>(null);
  const [loading, setLoading] = useState(false);
  const [error, setError] = useState('');

  useEffect(() => () => logo?.bitmap.close(), [logo]);

  return {
    logo, loading, error,
    async choose(files: File[]) {
      const { file, notice } = sortLogo(files);
      setError(notice);
      if (!file) return;
      setLoading(true);
      try {
        setLogo(await readLogo(file));
        onChange?.();
      } catch (failure) {
        setError((failure as Error).message);
      } finally {
        setLoading(false);
      }
    },
    remove() {
      setLogo(null);
      setError('');
      onChange?.();
    },
  };
}

interface LogoFieldProps {
  value: ReturnType<typeof useLogo>;
  hint: string;
  disabled?: boolean;
  /** 可以不放商標的地方，才需要移除。 */
  removable?: boolean;
}

export function LogoField({ value: { logo, loading, choose, remove }, hint, disabled, removable = false }: LogoFieldProps) {
  const input = useRef<HTMLInputElement>(null);
  return (
    <div className="field watermark-logo">
      <span className="field__label">圖片或商標</span>
      <input ref={input} type="file" hidden accept={LOGO_ACCEPT} aria-label="圖片或商標檔案" onChange={(event) => {
        const files = Array.from(event.currentTarget.files ?? []);
        event.currentTarget.value = '';
        void choose(files);
      }} />
      <div className="watermark-logo__buttons">
        <button type="button" className="btn btn--secondary" disabled={disabled || loading} onClick={() => input.current?.click()}>
          {logo ? '更換' : '選取'}圖片或商標
        </button>
        {removable && logo && <button type="button" className="btn btn--ghost" disabled={disabled} aria-label={`移除 ${logo.name}`} onClick={remove}>移除</button>}
      </div>
      <p className="field__hint" role="status">{loading ? '正在讀取…' : logo ? `${logo.name} · ${logo.detail}` : hint}</p>
    </div>
  );
}
