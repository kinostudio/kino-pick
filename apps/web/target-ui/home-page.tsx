import { useEffect, useRef, useState, type ReactNode } from 'react';
import {
  appendGuestLinkPassword,
  isGuestEntryPath,
  parseGuestEntryFragment,
} from './guest-link';
import {
  navigateGuestLinkTarget,
  normalizeShortContentPath,
} from './guest-short-entry';
import normalDemo from './assets/home-demo/normal-manifest.json';
import denseDemo from './assets/home-demo/manifest.json';
import { paintScene, ringPath } from './home-scene';
import { KinoLogo } from './kino-logo';
import './home-page.css';

const STEPS = [
  { title: '挑選', text: '圈出你喜歡的照片', ms: 2600 },
  { title: '留言', text: '寫下想改的地方', ms: 3600 },
  { title: '完成', text: '拖曳比對修圖前後', ms: 2200 },
] as const;

const BAD_LINK = '這個連結不完整。請回到攝影師傳給你的訊息，複製整條連結。';

/** 只接受本站的完整相簿連結；回傳要前往的網址，否則丟出錯誤。 */
export function guestLinkTarget(
  input: string,
  password: string,
  origin: string,
) {
  const url = new URL(input.trim());
  url.pathname = normalizeShortContentPath(url.pathname);
  const credentials = parseGuestEntryFragment(url.hash);
  if (
    url.origin !== origin ||
    url.username ||
    url.password ||
    url.search ||
    !isGuestEntryPath(url.pathname) ||
    credentials.invalid ||
    !credentials.token
  )
    throw new Error('INVALID_SHARE_LINK');
  if (password && !url.hash.includes('&password='))
    return appendGuestLinkPassword(url.href, password);
  return url.href;
}

function Scene({ children }: { children: ReactNode }) {
  const scene = useRef<HTMLDivElement>(null);
  const before = useRef<HTMLCanvasElement>(null);
  const after = useRef<HTMLCanvasElement>(null);
  const still =
    typeof window.matchMedia === 'function' &&
    window.matchMedia('(prefers-reduced-motion: reduce)').matches;
  const [step, setStep] = useState(still ? 3 : 1);
  const [auto, setAuto] = useState(!still);
  const [split, setSplit] = useState(() =>
    window.innerWidth <= 820 ? 30 : 42,
  );
  const [dragging, setDragging] = useState(false);

  useEffect(() => {
    const node = scene.current;
    if (!node) return;
    let timer = 0;
    const draw = () => {
      const { clientWidth: w, clientHeight: h } = node;
      if (!w || !before.current || !after.current) return;
      const width = Math.round(
        Math.min(2000, w * Math.min(2, window.devicePixelRatio || 1)),
      );
      paintScene(
        before.current,
        after.current,
        width,
        Math.round((width * h) / w),
        window.innerWidth <= 820,
      );
    };
    draw();
    const redraw = () => {
      clearTimeout(timer);
      timer = window.setTimeout(draw, 150);
    };
    window.addEventListener('resize', redraw);
    return () => {
      clearTimeout(timer);
      window.removeEventListener('resize', redraw);
    };
  }, []);

  // 三個步驟只自動演一次，演完停在比對。
  useEffect(() => {
    if (!auto) return;
    const timer = window.setTimeout(
      () => {
        if (step < 3) setStep(step + 1);
        else setAuto(false);
      },
      STEPS[step - 1]?.ms,
    );
    return () => clearTimeout(timer);
  }, [auto, step]);

  return (
    <>
      {children}
      <div
        ref={scene}
        className="home-scene"
        data-step={step}
        data-dragging={dragging || undefined}
        style={
          {
            '--x': step === 3 ? split + '%' : '100%',
          } as React.CSSProperties
        }
      >
        <canvas ref={before} aria-hidden="true" />
        <canvas ref={after} className="home-after" aria-hidden="true" />
        <input
          type="range"
          min={2}
          max={98}
          value={split}
          aria-label="拖曳比對修圖前後"
          disabled={step !== 3}
          onChange={(event) => {
            setDragging(true);
            setAuto(false);
            setSplit(Number(event.target.value));
          }}
        />
        <div className="home-shade" />
        <i className="home-bar" />
        {[1, 2].map((ring) => (
          <svg
            key={ring}
            className={'home-ring home-ring-' + ring}
            viewBox="0 0 100 100"
            preserveAspectRatio="none"
            aria-hidden="true"
          >
            <path className="edge" d={ringPath(ring)} />
            <path className="mark" d={ringPath(ring)} />
          </svg>
        ))}
        <p className="home-note" aria-hidden="true">
          後面的路人可以修掉嗎？<small>客戶留言（示意）</small>
        </p>
      </div>
      <div className="home-steps" data-auto={auto || undefined}>
        {STEPS.map((item, index) => (
          <button
            key={item.title}
            type="button"
            aria-pressed={step === index + 1}
            style={{ '--t': item.ms + 'ms' } as React.CSSProperties}
            onClick={() => {
              setAuto(false);
              setDragging(false);
              setSplit(window.innerWidth <= 820 ? 30 : 42);
              setStep(index + 1);
            }}
          >
            <b>{item.title}</b>
            <span>{item.text}</span>
          </button>
        ))}
      </div>
    </>
  );
}

// The photos are exported from the approved C+ prototype's Canvas 2D
// drawings. This demonstration is entirely local and never submits to an API.
function HomeAlbumDemo() {
  const [dense, setDense] = useState(false);
  const [normalSelected, setNormalSelected] = useState(
    () => new Set([1, 4, 6, 9, 13]),
  );
  const [denseSelected, setDenseSelected] = useState(
    () =>
      new Set(
        Array.from({ length: 60 }, (_, index) => index).filter(
          (index) => index % 3 === 1,
        ),
      ),
  );
  const selected = dense ? denseSelected : normalSelected;
  const setSelected = dense ? setDenseSelected : setNormalSelected;
  const [submitted, setSubmitted] = useState(false);
  const [limitError, setLimitError] = useState(false);
  const [lastPicked, setLastPicked] = useState<string | null>(null);
  const photos = dense ? denseDemo : normalDemo;
  return (
    <section className="home-album-demo" aria-label="挑片互動示範">
      <header>
        <h2>進到相簿，照片就在眼前</h2>
        <button
          type="button"
          className="home-demo-secondary"
          aria-pressed={dense}
          onClick={() => {
            setDense(!dense);
            setLastPicked(null);
            setSubmitted(false);
            setLimitError(false);
          }}
        >
          {dense ? '改回一般大小' : '改看 60 張的樣子'}
        </button>
      </header>
      <div className="home-demo-gallery">
        <div className="home-demo-grid" data-dense={dense}>
          {photos.map((photo, index) => (
            <button
              type="button"
              key={photo.file}
              aria-label={'示範照片 ' + (index + 1)}
              aria-pressed={selected.has(index)}
              data-just-picked={lastPicked === photo.file || undefined}
              onClick={() => {
                setSubmitted(false);
                setLimitError(false);
                setLastPicked(selected.has(index) ? null : photo.file);
                setSelected((old) => {
                  const next = new Set(old);
                  if (next.has(index)) next.delete(index);
                  else next.add(index);
                  return next;
                });
              }}
            >
              <img
                src={
                  new URL(`./assets/home-demo/${photo.file}`, import.meta.url)
                    .href
                }
                width={photo.w}
                height={photo.h}
                alt=""
                loading="lazy"
                decoding="async"
              />
              {lastPicked === photo.file && selected.has(index) && (
                <svg
                  className="home-pick-ring"
                  viewBox="0 0 100 100"
                  preserveAspectRatio="none"
                  aria-hidden="true"
                >
                  <path d={ringPath(index)} />
                  <path d={ringPath(index)} />
                </svg>
              )}
              <span className="home-demo-check" aria-hidden="true" />
            </button>
          ))}
        </div>
        <div className="home-demo-submit">
          <span role="status">
            {submitted ? (
              '示範已送出'
            ) : (
              <>
                已選 <b>{selected.size}</b>／30 張
                {limitError && (
                  <small className="home-demo-limit">
                    請取消 {selected.size - 30} 張再送出。
                  </small>
                )}
              </>
            )}
          </span>
          <button
            type="button"
            disabled={!selected.size || submitted}
            onClick={() => {
              if (selected.size > 30) setLimitError(true);
              else setSubmitted(true);
            }}
          >
            {submitted ? '已送出（示範）' : '送出挑片'}
          </button>
        </div>
      </div>
    </section>
  );
}

export function HomePage({
  notFound = false,
  notice,
}: {
  notFound?: boolean;
  notice?: string;
}) {
  const [link, setLink] = useState('');
  const [password, setPassword] = useState('');
  const [error, setError] = useState('');
  return (
    <main className="home-page">
      <section
        className="home-hero"
        data-notice={!!(notice || notFound) || undefined}
      >
        <header>
          <p>
            <KinoLogo className="home-logo" /> Kino Pick
          </p>
          <a href="/dashboard">攝影師登入</a>
        </header>
        {(notice || notFound) && (
          <p role="alert" className="home-notice">
            {notice || '找不到這個頁面。可能是網址少了幾個字。'}
          </p>
        )}
        <Scene>
          <div className="home-text">
            <h1>
              打開連結，
              <br />
              直接挑照片。
            </h1>
            <p>
              選照片、留言、比對修圖前後，都在同一個畫面完成。不用註冊，手機也能用。
            </p>
            <form
              noValidate
              onSubmit={(event) => {
                event.preventDefault();
                try {
                  navigateGuestLinkTarget(
                    guestLinkTarget(link, password, window.location.origin),
                  );
                } catch {
                  setError(link.trim() ? BAD_LINK : '請貼上相簿連結。');
                }
              }}
            >
              <label htmlFor="home-link">相簿連結</label>
              <input
                id="home-link"
                value={link}
                inputMode="url"
                autoComplete="off"
                autoCapitalize="off"
                spellCheck={false}
                placeholder="貼上攝影師傳給你的完整連結"
                aria-invalid={!!error}
                aria-describedby="home-error"
                onChange={(event) => {
                  setLink(event.target.value);
                  setError('');
                }}
              />
              <div>
                <span>
                  <label htmlFor="home-password">
                    密碼<small>（有設定才填）</small>
                  </label>
                  <input
                    id="home-password"
                    type="password"
                    autoComplete="off"
                    value={password}
                    onChange={(event) => setPassword(event.target.value)}
                  />
                </span>
                <button type="submit">打開相簿</button>
              </div>
              <p id="home-error" role="status">
                {error}
              </p>
            </form>
          </div>
        </Scene>
      </section>
      <HomeAlbumDemo />
      <section className="home-how">
        <h2>從收到連結到拿到照片</h2>
        <ol>
          <li>
            <h3>收到連結</h3>
            <p>攝影師上傳照片，傳一條連結給你。</p>
          </li>
          <li>
            <h3>挑選和留言</h3>
            <p>用手機或電腦選出喜歡的，想改哪裡就寫在照片上。</p>
          </li>
          <li>
            <h3>下載成品</h3>
            <p>攝影師修好後，從同一條連結拿到照片。</p>
          </li>
        </ol>
      </section>
    </main>
  );
}
