import { useEffect, useState } from 'react';
import { arrange, CATEGORIES, COMMON_FEATURES, featuresNamed, type Section } from '../lib/catalog';
import { FEATURE_ACCEPT, featuresFor, searchFeatures, titleFor, type Feature } from '../lib/features';
import { moves } from '../lib/moving-kinds';
import { addressOf } from '../lib/address';
import { canDrag } from '../lib/file-accept';
import { type CategoryTitle } from '../lib/modules';
import { FilePicker } from './FilePicker';
import { moveRadio } from './ModeSwitch';
import { HomeHelp } from './HomeHelp';
import { ModuleIcon } from './ModuleIcon';

const COMMON_TAB = '常用';
const TABS = [COMMON_TAB, ...CATEGORIES.map(({ title }) => title)] as const;

/** 首頁：搜尋、先放檔案，或依類型找。 */
export function FeatureHome({ given, recent, onOpen, onForget }: {
  /** 從其他工具帶過來的結果。每次都是新的陣列，會取代原本選的檔案。 */
  given?: File[];
  /** 最近用過的功能名稱，最新的在前面。 */
  recent: readonly string[];
  onOpen: (feature: Feature, files?: File[]) => void;
  onForget: () => void;
}) {
  const [tab, setTab] = useState<typeof COMMON_TAB | CategoryTitle>(COMMON_TAB);
  const [files, setFiles] = useState<File[]>([]);
  const [query, setQuery] = useState('');
  const [taken, setTaken] = useState<File[]>();
  if (given !== taken) {
    setTaken(given);
    setFiles(given ?? []);
    setQuery('');
  }
  const [moving, setMoving] = useState<readonly File[]>([]);
  useEffect(() => {
    let current = true;
    void Promise.all(files.map(moves)).then((each) => { if (current) setMoving(files.filter((_, at) => each[at])); });
    return () => { current = false; };
  }, [files]);
  const possible = featuresFor(files, moving);
  const { features: found, note } = searchFeatures(query, possible);
  const used = featuresNamed(recent);
  const usedHere = used.filter((feature) => possible.includes(feature));
  const narrowed = files.length > 0 || query.trim() !== '';

  function choose(feature: Feature) {
    onOpen(feature, files.length ? files : undefined);
    setFiles([]);
    setQuery('');
  }

  const listSections = (sections: readonly Section[]) => sections.map(({ title, features }) => (
    <section key={title} aria-label={title}>
      <h2 className="feature-title">{title}</h2>
      {list(features)}
    </section>
  ));
  const list = (features: readonly Feature[]) => (
    <ul className="features">
      {features.map((feature) => (
        <li key={feature.title}>
          <a className="feature" href={addressOf(feature)} onClick={(event) => {
            if (event.metaKey || event.ctrlKey || event.shiftKey) return;
            event.preventDefault();
            choose(feature);
          }}>
            <span className="feature__icon"><ModuleIcon id={feature.tool} /></span>
            <span className="feature__text">
              <strong>{titleFor(feature, files)}</strong>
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
        <p className="hero__desc">圖片、影片、音訊和 PDF 都能處理。免費、不用註冊，檔案不會離開你的裝置。</p>
      </section>
      <form className="feature-search" role="search" onSubmit={(event) => {
        event.preventDefault();
        // 做不到或只找到接近的功能時，先看說明再選，不直接打開。
        if (query.trim() && found[0] && !note) choose(found[0]);
      }}>
        <input type="search" className="field__input" aria-label="搜尋想做的事" placeholder={files.length > 0 && possible.length > 8 ? `在這 ${possible.length} 個功能裡找` : '例如：去背、合併 PDF、影片轉 GIF'}
          value={query} onChange={(event) => setQuery(event.currentTarget.value)} />
      </form>
      <FilePicker what="檔案" asIs accept={FEATURE_ACCEPT} formats="圖片、影片、GIF、音訊、PDF、SVG、字幕檔" multiple
        prompt={`先選檔案，看看能做什麼${canDrag() ? '（也可以拖進來或貼上）' : ''}`} current={names}
        onFiles={(added) => setFiles((previous) => [...previous, ...added])} />
      {narrowed ? (
        <section aria-label="符合的功能">
          <div className="feature-heading">
            <h2 className="feature-title" role="status">
              {files.length > 1 && possible.every(({ tool }) => tool === 'rename') ? '不同種類的檔案只能一起改檔名'
                : note ?? (files.length ? `可以對${files.length > 1 ? '這些檔案' : '這個檔案'}做的事` : `找到 ${found.length} 個功能`)}
            </h2>
            <button type="button" className="btn btn--ghost" onClick={() => {
              setFiles([]);
              setQuery('');
            }}>看全部功能</button>
          </div>
          {files.length > 0 && !query.trim() ? (
            <div className="feature-sections">
              {listSections([
                ...(usedHere.length ? [{ title: '最近用過', features: usedHere }] : []),
                ...arrange(found, files, moving),
              ])}
            </div>
          ) : list(found)}
          {files.length > 1 && <p className="field__hint feature-more">其他功能請分開選檔案。</p>}
        </section>
      ) : (
        <>
          <div className="category-tabs" role="radiogroup" aria-label="依類型找" onKeyDown={moveRadio}>
            {TABS.map((title) => (
              <button key={title} type="button" role="radio" aria-checked={tab === title} tabIndex={tab === title ? 0 : -1}
                className={`category-tab ${tab === title ? 'category-tab--active' : ''}`} onClick={() => setTab(title)}>{title}</button>
            ))}
          </div>
          {tab !== COMMON_TAB ? listSections(CATEGORIES.find(({ title }) => title === tab)!.sections) : (
            <>
              {used.length > 0 && (
                <section aria-label="最近用過">
                  <div className="feature-heading">
                    <h2 className="feature-title">最近用過</h2>
                    <button type="button" className="btn btn--ghost" onClick={onForget}>清除紀錄</button>
                  </div>
                  {list(used)}
                </section>
              )}
              {listSections([{ title: '常用功能', features: COMMON_FEATURES.filter((feature) => !used.includes(feature)) }])}
            </>
          )}
          <HomeHelp />
        </>
      )}
    </>
  );
}
