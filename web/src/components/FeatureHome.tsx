import { useState } from 'react';
import { FEATURE_ACCEPT, featureGroups, featuresFor, searchFeatures, type Feature } from '../lib/features';
import { hashOf } from '../lib/modules';
import { FilePicker } from './FilePicker';
import { ModuleIcon } from './ModuleIcon';

/** 首頁：列出所有功能。可以直接點、搜尋，或先放檔案，再從能做的事裡選。 */
export function FeatureHome({ given, onOpen }: {
  /** 從其他工具帶過來的結果。每次都是新的陣列，會取代原本選的檔案。 */
  given?: File[];
  onOpen: (feature: Feature, files?: File[]) => void;
}) {
  const [files, setFiles] = useState<File[]>([]);
  const [query, setQuery] = useState('');
  const [taken, setTaken] = useState<File[]>();
  if (given !== taken) {
    setTaken(given);
    setFiles(given ?? []);
    setQuery('');
  }
  const possible = featuresFor(files);
  const { features: found, note } = searchFeatures(query, possible);
  const narrowed = files.length > 0 || query.trim() !== '';

  function choose(feature: Feature) {
    onOpen(feature, files.length ? files : undefined);
    setFiles([]);
    setQuery('');
  }

  const list = (features: readonly Feature[]) => (
    <ul className="features">
      {features.map((feature) => (
        <li key={feature.title}>
          <a className="feature" href={hashOf(feature)} onClick={(event) => {
            if (event.metaKey || event.ctrlKey || event.shiftKey) return;
            event.preventDefault();
            choose(feature);
          }}>
            <span className="feature__icon"><ModuleIcon id={feature.tool} /></span>
            <span className="feature__text">
              <strong>{feature.title}</strong>
              <span>{feature.desc}</span>
            </span>
          </a>
        </li>
      ))}
    </ul>
  );

  const names = files.length > 1 ? `${files[0].name} 等 ${files.length} 個檔案` : files[0]?.name;
  return (
    <>
      <section className="hero">
        <h1 className="hero__title">想做什麼？</h1>
        <p className="hero__desc">選功能、搜尋，或先放檔案都可以。檔案不會離開你的裝置。</p>
      </section>
      <form className="feature-search" role="search" onSubmit={(event) => {
        event.preventDefault();
        // 做不到或只找到接近的功能時，先看說明再選，不直接打開。
        if (query.trim() && found[0] && !note) choose(found[0]);
      }}>
        <input type="search" className="field__input" aria-label="搜尋想做的事" placeholder="例如：去背、合併 PDF、影片轉 GIF"
          value={query} onChange={(event) => setQuery(event.currentTarget.value)} />
      </form>
      <FilePicker what="檔案" accept={FEATURE_ACCEPT} formats="圖片、影片、GIF、音訊、PDF、SVG" multiple
        prompt="先選檔案，看看能做什麼（也可以拖進來或貼上）" current={names}
        onFiles={(added) => setFiles((previous) => [...previous, ...added])} />
      {narrowed ? (
        <section aria-label="符合的功能">
          <div className="feature-heading">
            <h2 className="feature-title" role="status">
              {files.length > 0 && possible.length === 0 ? '沒有功能可以同時處理這幾種檔案，請分開選'
                : note ?? (files.length ? `可以對${files.length > 1 ? '這些檔案' : '這個檔案'}做的事` : `找到 ${found.length} 個功能`)}
            </h2>
            <button type="button" className="btn btn--ghost" onClick={() => {
              setFiles([]);
              setQuery('');
            }}>看全部功能</button>
          </div>
          {list(found)}
          {files.length > 1 && <p className="field__hint feature-more">其他功能一次處理一個檔案，請分開選。</p>}
        </section>
      ) : featureGroups.map(({ title, features }) => (
        <section key={title} aria-label={title}>
          <h2 className="feature-title">{title}</h2>
          {list(features)}
        </section>
      ))}
    </>
  );
}
