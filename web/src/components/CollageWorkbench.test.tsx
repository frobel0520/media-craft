// @vitest-environment jsdom
import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import { act, cleanup, fireEvent, render, screen } from '@testing-library/react';
import type { CollageWorkerRequest, CollageWorkerResponse } from '../workers/collage.worker';
import { CollageWorkbench } from './CollageWorkbench';

const mocks = vi.hoisted(() => ({
  startCollageTask: vi.fn(),
  /** 檔名結尾的數字是捲動位置，較大的接在較小的下面。 */
  findOverlap: vi.fn((above: { at: number }, below: { at: number }) => (below.at > above.at ? { bottom: 60, top: 40 } : null)),
}));
vi.mock('../lib/collage-job', () => ({ startCollageTask: mocks.startCollageTask }));
vi.mock('../lib/screenshot-overlap', async (original) => {
  const actual = await original<typeof import('../lib/screenshot-overlap')>();
  return { ...actual, findOverlap: mocks.findOverlap };
});

const saved: string[] = [];
vi.mock('../lib/save-file', () => ({ saveFile: (file: File) => saved.push(file.name) }));

const renders: Array<Extract<CollageWorkerRequest, { type: 'render' }>> = [];
const closed: string[] = [];

beforeEach(() => {
  renders.length = closed.length = saved.length = 0;
  mocks.startCollageTask.mockImplementation((request: CollageWorkerRequest, onUpdate: (update: CollageWorkerResponse) => void) => {
    const work = async () => {
      if (request.type === 'render') {
        renders.push(request);
        return { type: 'done', output: { blob: new Blob(['x'], { type: request.format }), width: 200, height: 700, reduced: false } };
      }
      request.files.forEach(({ name }, index) => onUpdate(name.startsWith('broken')
        ? { type: 'unreadable', index, message: '無法讀取這張圖片' }
        : {
          type: 'loaded', index, image: {
            width: 200, height: 400, preview: { width: 200, height: 400, close: () => closed.push(name) } as unknown as ImageBitmap,
            signature: { at: Number(/\d+/.exec(name)?.[0]), width: 200, height: 400 } as never,
          },
        }));
      return { type: 'done' };
    };
    return { result: work(), cancel: vi.fn() };
  });
  vi.spyOn(HTMLCanvasElement.prototype, 'getContext').mockReturnValue(null);
  vi.stubGlobal('URL', Object.assign(URL, { createObjectURL: () => 'blob:result', revokeObjectURL: vi.fn() }));
  render(<CollageWorkbench />);
});

afterEach(() => {
  cleanup();
  vi.unstubAllGlobals();
  vi.restoreAllMocks();
});

const add = (...names: string[]) => act(async () => {
  fireEvent.change(document.querySelector('input[type=file]')!, {
    target: { files: names.map((name) => new File(['x'], name, { type: 'image/png' })) },
  });
});
const create = () => act(async () => fireEvent.click(screen.getByRole('button', { name: '下載 JPEG' })));

it('joins repeated screenshots and passes the cut to the renderer', async () => {
  await add('s1.png', 's2.png');
  expect(screen.getByText(/已接合 1 處/)).toBeTruthy();
  expect(screen.getByText('200 × 700 · JPEG')).toBeTruthy();
  await create();
  expect(renders[0].trims).toEqual([{ top: 0, bottom: 60 }, { top: 40, bottom: 0 }]);
  expect(saved).toEqual(['s1-joined.jpg']);
  // 設定沒改，再按一次直接下載做好的。
  await create();
  expect(saved).toHaveLength(2);
  expect(renders).toHaveLength(1);
  fireEvent.click(screen.getByLabelText('自動接合截圖重複的部分'));
  expect(screen.getByText('200 × 800 · JPEG')).toBeTruthy();
  await create();
  expect(renders).toHaveLength(2);
});

it('offers to reverse screenshots that were taken from the bottom up', async () => {
  await add('s3.png', 's2.png', 's1.png');
  expect(screen.getByText('這些截圖的順序好像相反')).toBeTruthy();
  fireEvent.click(screen.getByRole('button', { name: '反轉順序' }));
  expect(screen.getByText(/已接合 2 處/)).toBeTruthy();
  await create();
  expect(renders[0].images.map(({ file }) => file.name)).toEqual(['s1.png', 's2.png', 's3.png']);
});

it('remembers size and gap for each layout', async () => {
  await add('a1.png', 'a2.png', 'a3.png');
  fireEvent.click(screen.getByRole('radio', { name: /格子拼貼/ }));
  fireEvent.change(screen.getByLabelText(/^輸出寬度/), { target: { value: '1600' } });
  fireEvent.change(screen.getByLabelText(/^間距/), { target: { value: '30' } });
  await create();
  expect(renders[0].options).toMatchObject({ layout: 'grid', size: 1600, gap: 30, columns: 2 });
  expect(renders[0].trims.every(({ top, bottom }) => top === 0 && bottom === 0)).toBe(true);
  fireEvent.click(screen.getByRole('radio', { name: /橫向並排/ }));
  await create();
  expect(renders[1].options).toMatchObject({ layout: 'row', size: null, gap: 0 });
});

it('names unreadable files, needs two images and frees removed ones', async () => {
  await add('a1.png', 'broken.jpg');
  expect(screen.getByRole('alert').textContent).toBe('broken.jpg：無法讀取這張圖片');
  expect(screen.getByRole<HTMLButtonElement>('button', { name: '下載 JPEG' }).disabled).toBe(true);
  expect(screen.getByText('請再加入至少一張圖片')).toBeTruthy();
  fireEvent.click(screen.getByRole('button', { name: '清空' }));
  expect(closed).toEqual(['a1.png']);
});
