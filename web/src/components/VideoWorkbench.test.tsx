// @vitest-environment jsdom
import { cleanup, fireEvent, render, screen } from '@testing-library/react';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { VideoWorkbench } from './VideoWorkbench';

afterEach(() => {
  cleanup();
  vi.unstubAllGlobals();
});

describe('VideoWorkbench', () => {
  it('renders FlexClip-style compression percentage controls and multi-format options', () => {
    vi.stubGlobal('MediaRecorder', {
      isTypeSupported: (mime: string) =>
        mime.startsWith('video/mp4') ||
        mime.startsWith('video/webm') ||
        mime.startsWith('video/x-matroska'),
    });

    render(<VideoWorkbench wasmReady={true} encodeWav={async () => new ArrayBuffer(0)} />);

    expect(screen.getByLabelText(/目標檔案大小/)).toBeTruthy();
    expect(screen.getByRole('button', { name: '40%（強壓縮）' })).toBeTruthy();

    fireEvent.click(screen.getByRole('button', { name: '40%（強壓縮）' }));
    expect(screen.getByLabelText<HTMLInputElement>(/目標檔案大小/).value).toBe('40');

    const formatSelect = screen.getByLabelText<HTMLSelectElement>('輸出格式');
    const optionValues = Array.from(formatSelect.options).map((opt) => opt.value);
    expect(optionValues).toEqual([
      'mp4-h264',
      'webm-vp9',
      'webm-vp8',
      'webm-av1',
      'mkv-h264',
      'mkv-vp9',
    ]);
  });

  it('switches between compression, video-to-GIF, WAV extract, and snapshot modes', () => {
    render(<VideoWorkbench wasmReady={true} encodeWav={async () => new ArrayBuffer(0)} />);

    fireEvent.click(screen.getByRole('radio', { name: /影片轉 GIF/ }));
    expect(screen.getByLabelText('GIF 尺寸上限')).toBeTruthy();
    expect(screen.getByLabelText('GIF 影格率')).toBeTruthy();

    fireEvent.click(screen.getByRole('radio', { name: /擷取畫面/ }));
    expect(screen.getByLabelText('畫面輸出格式')).toBeTruthy();

    fireEvent.click(screen.getByRole('radio', { name: /壓縮與轉檔/ }));
    fireEvent.click(screen.getByRole('radio', { name: '指定位元率（Mbps）' }));
    expect(screen.getByLabelText('畫質位元率')).toBeTruthy();
  });

  it('takes snapshots as JPEG when the browser cannot write WebP', () => {
    render(<VideoWorkbench wasmReady={true} encodeWav={async () => new ArrayBuffer(0)} unsupported={['image/webp', 'image/avif']} />);
    fireEvent.click(screen.getByRole('radio', { name: /擷取畫面/ }));

    const select = screen.getByLabelText<HTMLSelectElement>('畫面輸出格式');
    expect(select.value).toBe('image/jpeg');
    expect(Array.from(select.options).filter((option) => option.disabled).map((option) => option.value)).toEqual(['image/webp']);
    expect(screen.getByText('這個瀏覽器無法輸出 WebP')).toBeTruthy();
  });
});
