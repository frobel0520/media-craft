/**
 * 產生 public/licenses/npm-packages.txt：列出正式版用到的 npm 套件與完整授權文字。
 *
 *   node scripts/third-party-notices.mjs          重新產生
 *   node scripts/third-party-notices.mjs --check  檢查檔案是否與 package-lock.json 一致
 *
 * Vite 壓縮時會移除套件原始檔裡的授權註解，所以聲明要另外隨站發布。
 */
import { existsSync, readdirSync, readFileSync, writeFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';

const webRoot = join(dirname(fileURLToPath(import.meta.url)), '..');
const outputPath = join(webRoot, 'public/licenses/npm-packages.txt');

/** 只有型別宣告、不會進入輸出檔的套件。 */
const TYPE_ONLY = /^(@types\/|undici-types$)/;

/** npm 套件本身沒有附授權檔時，改指向已另外收錄的檔案或註明來源。 */
const LICENSE_FALLBACK = {
  'onnxruntime-web': '授權全文見 onnxruntime.txt，內含元件見 onnxruntime-third-party.txt。',
  'onnxruntime-common': '授權全文見 onnxruntime.txt。',
  'guid-typescript': 'npm 套件未附授權檔；package.json 標示為 ISC，作者 nicolas。\n來源：https://github.com/NicolasDeveloper/guid-typescript',
};

/** 套件內另外授權、而且會進入輸出檔的元件。 */
const BUNDLED_LICENSES = {
  'pdfjs-dist': [
    'cmaps/LICENSE',
    'iccs/LICENSE',
    'standard_fonts/LICENSE_FOXIT',
    ...['JBIG2', 'OPENJPEG', 'QCMS'].flatMap((name) => [`wasm/LICENSE_PDFJS_${name}`, `wasm/LICENSE_${name}`]),
  ],
};

function readLicenseText(packageDir, name) {
  const files = existsSync(packageDir)
    ? [
        ...readdirSync(packageDir).filter((file) => /^(licen[cs]e|copying|notice)/i.test(file)).sort(),
        ...(BUNDLED_LICENSES[name] ?? []),
      ]
    : [];
  if (files.length > 0) {
    return files.map((file) => readFileSync(join(packageDir, file), 'utf8').replace(/\r\n/g, '\n').trim()).join('\n\n');
  }
  const fallback = LICENSE_FALLBACK[name];
  if (!fallback) throw new Error(`${name} 沒有授權檔，請在 LICENSE_FALLBACK 補上來源`);
  return fallback;
}

export function collectRuntimePackages(lock) {
  return Object.entries(lock.packages)
    .filter(([path, entry]) => path && !entry.dev && !entry.devOptional && !entry.optional)
    .map(([path, entry]) => ({
      path,
      name: path.slice(path.lastIndexOf('node_modules/') + 'node_modules/'.length),
      version: entry.version,
      license: entry.license ?? '未標示',
    }))
    .filter(({ name }) => !TYPE_ONLY.test(name))
    .sort((a, b) => (a.name < b.name ? -1 : 1));
}

/** MPL 要求告知收到執行檔的人去哪裡取得原始碼；npm 套件本身就包含原始碼。 */
function sourceNotice({ name, version, license }) {
  return license.includes('MPL') ? [`  原始碼（未經修改）：https://www.npmjs.com/package/${name}/v/${version}`] : [];
}

export function renderNotices(root = webRoot) {
  const lock = JSON.parse(readFileSync(join(root, 'package-lock.json'), 'utf8'));
  const packages = collectRuntimePackages(lock);
  const byText = new Map();
  for (const item of packages) {
    const text = readLicenseText(join(root, item.path), item.name);
    byText.set(text, [...(byText.get(text) ?? []), item]);
  }

  const lines = [
    'media-craft 使用的 npm 套件與授權',
    '',
    '本檔由 web/scripts/third-party-notices.mjs 依 package-lock.json 產生，請勿手動修改。',
    '去背模型 U²-Net 的授權見 U2Net.txt。',
    '',
    ...packages.flatMap((item) => [`- ${item.name} ${item.version}（${item.license}）`, ...sourceNotice(item)]),
  ];
  for (const [text, items] of byText) {
    lines.push('', '='.repeat(72), ...items.map(({ name, version, license }) => `${name} ${version}（${license}）`), '='.repeat(72), '', text);
  }
  return `${lines.join('\n')}\n`;
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  const expected = renderNotices();
  if (process.argv.includes('--check')) {
    const actual = existsSync(outputPath) ? readFileSync(outputPath, 'utf8') : '';
    if (actual !== expected) {
      console.error('public/licenses/npm-packages.txt 與目前套件不一致，請執行 npm run licenses');
      process.exit(1);
    }
    console.log('授權聲明與 package-lock.json 一致');
  } else {
    writeFileSync(outputPath, expected);
    console.log(`已產生 ${outputPath.slice(webRoot.length + 1)}`);
  }
}
