import { applyLook } from '../lib/picture-look';
import { errorMessage } from '../lib/error-message';
import { formatOutputFileName, planOutput, type OutputPlan } from '../lib/image-file';
import { decodeImage } from '../lib/decode-image';
import { drawPlan } from '../lib/draw-plan';
import { MediaWasmEngine } from '../lib/wasm-client';
import { renderFaviconBundle } from '../lib/favicon-bundle';
import { isExactWebp, sameFormat } from '../lib/image-settings';
import { findUnsupportedFormats, formatName } from '../lib/image-encoders';
import { encodeLosslessPng, encodePalettePng } from '../lib/png';
import { encodeColorsToTarget, encodeToTarget } from '../lib/target-size';
import { encodeFewColorsWebp, encodeLosslessWebp, startScale } from '../lib/webp-lossless';
import type { CropSelection, OutputFormat, ProcessOptions, TargetOutcome, WorkerRequest, WorkerResponse } from '../types';

/** 自己壓的無損 PNG 比瀏覽器的小兩到五成，但比較慢；太大的圖交給瀏覽器。 */
const MAX_OWN_PNG_PIXELS = 1 << 24;

let enginePromise: Promise<MediaWasmEngine> | null = null;

function extForMime(mime: OutputFormat): string {
  switch (mime) {
    case 'image/webp':
      return 'webp';
    case 'image/jpeg':
      return 'jpg';
    case 'image/png':
      return 'png';
    case 'image/avif':
      return 'avif';
    case 'image/bmp':
      return 'bmp';
    case 'image/x-icon':
      return 'ico';
  }
}

function buildOutputFileName(originalName: string, ext: string, suffix: string): string {
  const base = originalName.replace(/\.[^/.]+$/, '');
  return `${base}${suffix}.${ext}`;
}

interface Converted {
  bytes: Uint8Array;
  width: number;
  height: number;
  mimeType: OutputFormat;
  target: TargetOutcome | null;
}

/** 已經決定要存成什麼格式。 */
type ConvertOptions = ProcessOptions & { outputFormat: OutputFormat };

let unsupported: OutputFormat[] = [];

function draw(bitmap: ImageBitmap, plan: OutputPlan, width: number, height: number, options: ConvertOptions) {
  const canvas = new OffscreenCanvas(width, height);
  const ctx = canvas.getContext('2d');
  if (!ctx) {
    throw new Error('這個瀏覽器無法在背景處理圖片，請更新瀏覽器');
  }

  drawPlan(ctx, bitmap, plan, options);
  ctx.resetTransform();
  applyLook(ctx, options);

  // Fill white background when converting transparent images to JPEG or BMP.
  // It goes in last, behind the picture, so that the colour settings leave it white.
  if (options.outputFormat === 'image/jpeg' || options.outputFormat === 'image/bmp') {
    ctx.globalCompositeOperation = 'destination-over';
    ctx.fillStyle = '#ffffff';
    ctx.fillRect(0, 0, width, height);
  }
  return { canvas, ctx };
}

/** 用原尺寸檢查；縮小時邊緣會變成半透明，看起來都像有透明。 */
async function hasTransparency(bytes: Uint8Array, type: string): Promise<boolean> {
  const bitmap = await decodeImage(new Blob([bytes.slice().buffer], { type }));
  try {
    const ctx = new OffscreenCanvas(bitmap.width, bitmap.height).getContext('2d', { willReadFrequently: true })!;
    ctx.drawImage(bitmap, 0, 0);
    const { data } = ctx.getImageData(0, 0, bitmap.width, bitmap.height);
    for (let at = 3; at < data.length; at += 4) if (data[at]! < 255) return true;
    return false;
  } finally {
    bitmap.close();
  }
}

async function compressAndConvert(
  engine: MediaWasmEngine,
  inputBytes: Uint8Array,
  inputMime: string,
  options: ConvertOptions,
  crop: CropSelection | null,
): Promise<Converted> {
  const mimeType = options.outputFormat;
  const inputBlob = new Blob([inputBytes.slice().buffer], { type: inputMime || 'application/octet-stream' });
  const bitmap = await decodeImage(inputBlob);
  try {
    const plan = planOutput(bitmap.width, bitmap.height, options, { crop });
    const { width, height } = plan;

    if (mimeType === 'image/bmp') {
      const { data } = draw(bitmap, plan, width, height, options).ctx.getImageData(0, 0, width, height);
      const bytes = engine.encodeBmp(new Uint8Array(data.buffer, data.byteOffset, data.byteLength), width, height);
      return { bytes, width, height, mimeType, target: null };
    }

    if (mimeType === 'image/x-icon') {
      const png = await draw(bitmap, plan, width, height, options).canvas.convertToBlob({ type: 'image/png' });
      const bytes = engine.encodeIco(new Uint8Array(await png.arrayBuffer()), width, height);
      return { bytes, width, height, mimeType, target: null };
    }

    let drawn = draw(bitmap, plan, width, height, options);
    const drawAt = (scale: number) => {
      const [w, h] = [width, height].map((side) => Math.max(1, Math.round(side * scale)));
      if (drawn.canvas.width !== w || drawn.canvas.height !== h) drawn = draw(bitmap, plan, w, h, options);
      return drawn;
    };
    const encode = async (scale: number, quality?: number): Promise<Blob> => {
      const blob = await drawAt(scale).canvas.convertToBlob({ type: mimeType, quality });
      if (blob.type !== mimeType) throw new Error(`這個瀏覽器無法輸出 ${formatName(mimeType)}，請改選 JPEG 或 PNG`);
      return blob;
    };
    let lossless: { of: OffscreenCanvas; file: Uint8Array<ArrayBuffer> } | null = null;
    const encodePng = async (scale: number, colors: number | null): Promise<{ size: number; blob: Blob; colors: number | null }> => {
      const { canvas, ctx } = drawAt(scale);
      const pack = (blob: Blob, used: number | null) => ({ size: blob.size, blob, colors: used });
      const huge = canvas.width * canvas.height > MAX_OWN_PNG_PIXELS;
      if (typeof CompressionStream === 'undefined' || (huge && colors === null)) return pack(await encode(scale), null);
      const pixels = ctx.getImageData(0, 0, canvas.width, canvas.height).data;
      if (!huge && lossless?.of !== canvas) lossless = { of: canvas, file: await encodeLosslessPng(pixels, canvas) };
      const exact = lossless?.of === canvas ? lossless.file : null;
      const reduced = colors === null ? null : await encodePalettePng(pixels, canvas, colors);
      // 顏色單純或規律的圖，不減少顏色反而更小。
      return exact && (!reduced || exact.length <= reduced.length)
        ? pack(new Blob([exact], { type: mimeType }), null)
        : pack(new Blob([reduced!], { type: mimeType }), colors);
    };

    /** `colors` 是 null 時無損。 */
    const encodeExactWebp = async (scale: number, colors: number | null): Promise<{ size: number; blob: Blob; colors: number | null }> => {
      const { canvas, ctx } = drawAt(scale);
      const file = colors === null
        ? await encodeLosslessWebp(engine, canvas)
        : await encodeFewColorsWebp(engine, ctx.getImageData(0, 0, canvas.width, canvas.height).data, canvas, colors);
      return { size: file.length, blob: new Blob([file], { type: mimeType }), colors };
    };
    /** 這兩種不靠品質設定壓縮。 */
    const byColors = mimeType === 'image/png' ? { encode: encodePng, colors: options.pngColors, start: () => 1 }
      : options.webpLossless ? { encode: encodeExactWebp, colors: null, start: () => startScale({ width, height }, () => drawAt(1).ctx.getImageData(0, 0, width, height).data) }
        : null;

    let blob: Blob;
    let target: TargetOutcome | null = null;
    let scale = 1;
    const { targetBytes } = options;
    const longestSide = Math.max(width, height);
    if (byColors && targetBytes === null) {
      ({ blob } = await byColors.encode(1, byColors.colors));
    } else if (byColors && targetBytes !== null) {
      const result = await encodeColorsToTarget({ targetBytes, longestSide, start: byColors.start(), encode: byColors.encode });
      [blob, scale] = [result.output.blob, result.scale];
      target = { reached: result.reached, quality: null, colors: result.output.colors, scale };
    } else if (targetBytes === null) {
      blob = await encode(1, Math.min(1, Math.max(0.1, options.quality / 100)));
    } else {
      const result = await encodeToTarget({ targetBytes, longestSide, encode });
      [blob, scale] = [result.output, result.scale];
      target = { reached: result.reached, quality: result.quality, colors: null, scale };
    }
    return {
      bytes: new Uint8Array(await blob.arrayBuffer()),
      width: Math.max(1, Math.round(width * scale)),
      height: Math.max(1, Math.round(height * scale)),
      mimeType,
      target,
    };
  } finally {
    bitmap.close();
  }
}

function post(msg: WorkerResponse, transfer: Transferable[] = []) {
  self.postMessage(msg, transfer);
}

self.onmessage = async (event: MessageEvent<WorkerRequest>) => {
  const req = event.data;

  try {
    if (req.type === 'init') {
      enginePromise = MediaWasmEngine.load(req.wasmUrl);
      await enginePromise;
      unsupported = await findUnsupportedFormats();
      post({ type: 'ready', unsupported });
      return;
    }

    if (!enginePromise) {
      throw new Error('工具還在載入，請稍候再試');
    }
    const engine = await enginePromise;

    if (req.type === 'inspect') {
      const bytes = new Uint8Array(req.buffer);
      const report = engine.inspectImage(bytes);
      post({ type: 'inspected', id: req.id, report });
      return;
    }

    if (req.type === 'process') {
      const start = performance.now();
      const inputBytes = new Uint8Array(req.buffer);
      const beforeReport = engine.inspectImage(inputBytes);

      if (req.options.mode === 'lossless-strip') {
        const cleaned = engine.stripMetadata(inputBytes);
        const afterReport = engine.inspectImage(cleaned);
        const ext = beforeReport.format === 'jpeg' ? 'jpg' : beforeReport.format;
        const fileName = buildOutputFileName(req.fileName, ext, '-clean');
        const durationMs = Math.max(1, Math.round(performance.now() - start));
        const outBuffer = cleaned.slice().buffer;
        post(
          {
            type: 'processed',
            id: req.id,
            buffer: outBuffer,
            mimeType: beforeReport.mimeType,
            fileName,
            width: afterReport.width ?? beforeReport.width ?? 0,
            height: afterReport.height ?? beforeReport.height ?? 0,
            beforeReport,
            afterReport,
            target: null,
            durationMs,
          },
          [outBuffer],
        );
        return;
      }

      const { outputFormat } = req.options;
      const converted = await compressAndConvert(engine, inputBytes, beforeReport.mimeType, {
        ...req.options,
        webpLossless: isExactWebp(req.options, unsupported),
        outputFormat: outputFormat !== 'same' ? outputFormat
          : sameFormat(beforeReport.format, unsupported) ?? (await hasTransparency(inputBytes, beforeReport.mimeType) ? 'image/png' : 'image/jpeg'),
      }, req.crop);
      // Verify output has 0 EXIF/metadata via Rust WASM; strip if browser added any ancillary chunk.
      let finalBytes = converted.bytes;
      let afterReport = engine.inspectImage(finalBytes);
      if (afterReport.hasPrivacyRisk) {
        finalBytes = engine.stripMetadata(finalBytes);
        afterReport = engine.inspectImage(finalBytes);
      }

      const ext = extForMime(converted.mimeType);
      const fileName = formatOutputFileName(req.fileName, ext, req.options.fileNameTemplate, {
        width: converted.width,
        height: converted.height,
        index: req.index,
      });
      const durationMs = Math.max(1, Math.round(performance.now() - start));
      const outBuffer = finalBytes.slice().buffer;

      post(
        {
          type: 'processed',
          id: req.id,
          buffer: outBuffer,
          mimeType: converted.mimeType,
          fileName,
          width: converted.width,
          height: converted.height,
          beforeReport,
          afterReport,
          target: converted.target,
          durationMs,
        },
        [outBuffer],
      );
      return;
    }

    if (req.type === 'favicon-bundle') {
      const bundle = await renderFaviconBundle(engine, req.buffer, req.options);
      post({ type: 'favicon-generated', id: req.id, bundle }, [bundle.zip, ...bundle.files.map((file) => file.buffer)]);
      return;
    }

    if (req.type === 'zip') {
      const entries = req.files.map((f) => ({
        name: f.name,
        bytes: new Uint8Array(f.buffer),
      }));
      const zipBytes = engine.buildZip(entries);
      const zipBuffer = zipBytes.slice().buffer;
      post({ type: 'zipped', id: req.id, buffer: zipBuffer }, [zipBuffer]);
      return;
    }

    if (req.type === 'encode-wav') {
      const pcm = new Uint8Array(req.pcmBuffer);
      const wavBytes = engine.encodeWav(pcm, req.sampleRate, req.channels);
      const wavBuffer = wavBytes.slice().buffer;
      post({ type: 'wav-encoded', id: req.id, buffer: wavBuffer }, [wavBuffer]);
      return;
    }

    if (req.type === 'gif-optimize') {
      const buffer = engine.optimizeGif(new Uint8Array(req.buffer)).slice().buffer;
      post({ type: 'gif-optimized', id: req.id, buffer }, [buffer]);
      return;
    }

    if (req.type === 'svg-clean') {
      const { svg, report } = engine.cleanSvg(new Uint8Array(req.buffer), req.settings);
      const svgBuffer = svg.slice().buffer;
      post({ type: 'svg-cleaned', id: req.id, buffer: svgBuffer, report }, [svgBuffer]);
    }
  } catch (err) {
    const id = 'id' in req ? req.id : 'init';
    const message = errorMessage(err, '無法處理這個檔案，請重試');
    post({ type: 'error', id, message });
  }
};
