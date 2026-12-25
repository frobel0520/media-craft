import { install, useInstallWay } from '../lib/install';

/** 首頁最下方：第一次來的人會想問的事。只寫查證過、目前做得到的。 */
const QUESTIONS: ReadonlyArray<{ question: string; answer: string }> = [
  {
    question: '檔案真的不會上傳嗎？',
    answer: '不會。檔案由瀏覽器直接在你的裝置上處理，這個網站沒有接收檔案的伺服器，瀏覽器也被設定成不能把資料送到其他網站。想確認的話，網頁打開後關掉網路，一樣可以用。',
  },
  { question: '要付費或註冊嗎？', answer: '都不用，也沒有次數限制，完成的檔案不會被加上這個網站的浮水印。' },
  { question: '沒有網路也能用嗎？', answer: '開過一次網頁之後就可以。圖片去背要先在有網路時用過一次，才會把需要的檔案存在你的裝置上。' },
  {
    question: '可以放到桌面或手機主畫面嗎？',
    answer: '可以，之後就像一般 App 一樣打開。Chrome 與 Edge 在選單裡找「安裝」或「加到主畫面」；iPhone 與 iPad 用 Safari 按「分享」（新版收在「⋯」裡），再選「加入主畫面」。用電腦的 Chrome 或 Edge 安裝後，在檔案上按右鍵也能選用它打開。',
  },
  { question: '檔案太大或處理很慢怎麼辦？', answer: '速度和能處理的大小看你的裝置，電腦通常比手機快很多。各工具可以加入的大小寫在選檔的地方。' },
  { question: '為什麼有些格式不能選？', answer: '影片和聲音由瀏覽器壓縮，每個瀏覽器做得到的格式不同，做不到的會寫出來。改用電腦版最新的 Chrome 或 Edge，能選的通常最多。' },
];

/** 還沒安裝、而且現在就能裝時才出現。 */
function InstallCard() {
  const way = useInstallWay();
  if (way === 'none') return null;
  return (
    <section className="install-card" aria-label="裝成 App">
      <img src={`${import.meta.env.BASE_URL}favicon.svg`} alt="" width="40" height="40" />
      <p>
        <strong>裝成 App，下次從{way === 'ios' ? '主畫面' : '桌面或主畫面'}打開</strong>
        <span>{way === 'ios' ? '在 Safari 按「分享」（新版收在「⋯」裡），再選「加入主畫面」。' : '不用下載安裝檔，沒有網路也能用。'}</span>
      </p>
      {way === 'prompt' && <button type="button" className="btn btn--secondary" onClick={() => void install()}>安裝</button>}
    </section>
  );
}

export function HomeHelp() {
  return (
    <>
      <InstallCard />
      <section className="home-help" aria-labelledby="home-help-title">
        <h2 id="home-help-title" className="feature-title">常見問題</h2>
        {QUESTIONS.map(({ question, answer }) => (
          <details key={question} className="fold">
            <summary className="fold__head"><strong>{question}</strong></summary>
            <p className="fold__body">{answer}</p>
          </details>
        ))}
      </section>
    </>
  );
}
