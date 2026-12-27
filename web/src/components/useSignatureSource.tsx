import { useEffect, useRef, useState } from 'react';
import { errorMessage } from '../lib/error-message';
import { drawnSignature, readSignature, type Signature, type SignatureImage } from '../lib/signature';
import { SignaturePad } from './SignaturePad';

interface Handlers {
  onAdd: (name: string, image: SignatureImage, versions?: Signature['versions']) => void;
  onError: (message: string) => void;
}

/** 手寫簽名，或選一張簽名、印章的圖片；圖片的網址在離開時一起收掉。 */
export function useSignatureSource(what: '簽名圖' | '印章圖', { onAdd, onError }: Handlers) {
  const [writing, setWriting] = useState(false);
  /** 正在讀取圖片。 */
  const [reading, setReading] = useState(false);
  const urls = useRef<string[]>([]);
  const picker = useRef<HTMLInputElement>(null);

  useEffect(() => () => {
    for (const url of urls.current) URL.revokeObjectURL(url);
  }, []);

  async function finishWriting(strokes: Parameters<typeof drawnSignature>[0], color: string) {
    setWriting(false);
    try {
      const image = await drawnSignature(strokes, color);
      urls.current.push(image.url);
      onAdd('手寫簽名', image);
    } catch (failure) {
      onError(errorMessage(failure, '無法產生簽名，請重試'));
    }
  }

  async function chooseImage(file: File | undefined) {
    if (!file) return;
    setReading(true);
    onError('');
    try {
      const { original, ink } = await readSignature(file);
      urls.current.push(original.url);
      if (ink) urls.current.push(ink.url);
      onAdd(file.name, ink ?? original, ink ? { ink, original } : undefined);
    } catch (failure) {
      onError(errorMessage(failure, `無法讀取${what}，請換一張`));
    } finally {
      setReading(false);
    }
  }

  return {
    reading,
    write: () => setWriting(true),
    choose: () => picker.current?.click(),
    /** 放在畫面任一處；平常看不到。 */
    dialogs: (
      <>
        <input ref={picker} type="file" hidden accept=".jpg,.jpeg,.png,.webp,image/jpeg,image/png,image/webp" aria-label={`${what}檔案`} onChange={(event) => {
          const file = event.currentTarget.files?.[0];
          event.currentTarget.value = '';
          void chooseImage(file);
        }} />
        {writing && <SignaturePad onDone={(strokes, color) => void finishWriting(strokes, color)} onClose={() => setWriting(false)} />}
      </>
    ),
  };
}
