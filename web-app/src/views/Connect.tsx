import { useEffect, useState } from 'preact/hooks';
import { ApiFailure, PiClient, normalizeBase } from '../lib/api.js';
import { store } from '../lib/store.js';

const KEY = 'marginalia.piUrl';
let memoryUrl = '';
export const savedUrl = () => store.get(KEY) ?? memoryUrl;
export const forgetUrl = () => { memoryUrl = ''; store.remove(KEY); };

type Phase =
  | { s: 'setup'; error?: string }
  | { s: 's1' | 's2' }
  | { s: 'done'; login: string }
  | { s: 'fail'; at: 0 | 1; title: string; detail: string };

/** First screen: asks for the Pi's URL once, then reaches the Pi and checks who you are. */
export function Connect({ onReady }: { onReady: (client: PiClient, login: string) => void }) {
  const [phase, setPhase] = useState<Phase>(() => (normalizeBase(savedUrl()) ? { s: 's1' } : { s: 'setup' }));
  const [url, setUrl] = useState(savedUrl());
  const [attempt, setAttempt] = useState(0);
  const base = normalizeBase(savedUrl());

  useEffect(() => {
    if (!base || phase.s === 'setup') return;
    let alive = true;
    const client = new PiClient(base);
    setPhase({ s: 's1' });
    (async () => {
      try {
        const h = await client.health();
        if (!alive) return;
        setPhase({ s: 'done', login: h.login });
        setTimeout(() => alive && onReady(client, h.login), 850);
      } catch (e) {
        if (!alive) return;
        if (e instanceof ApiFailure && e.kind === 'denied') {
          setPhase({ s: 'fail', at: 1, title: '本人を確かめられませんでした', detail: 'この端末の Tailscale アカウントが、Pi に登録されたものと違います。' });
        } else {
          setPhase({ s: 'fail', at: 0, title: 'Pi につながりません', detail: 'この端末が tailnet に入っているか確かめてください。Pi が止まっていることや、このページの URL が Pi に登録されていないこともあります。' });
        }
      }
    })();
    return () => { alive = false; };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [attempt, base]);

  if (phase.s === 'setup') {
    const go = () => {
      const n = normalizeBase(url);
      if (!n) return setPhase({ s: 'setup', error: 'https:// で始まる URL（パスなし）を入れてください' });
      memoryUrl = n;
      store.set(KEY, n);
      setPhase({ s: 's1' });
      setAttempt((a) => a + 1);
    };
    return (
      <div class="setup on"><div>
        <h1 class="title" style="font-size:28px">Pi の URL</h1>
        <div class="card props"><div class="prop"><label class="v edit">
          <input placeholder="https://〇〇〇.ts.net" inputMode="url" autoComplete="off" value={url}
            onInput={(e) => setUrl(e.currentTarget.value)} onKeyDown={(e) => e.key === 'Enter' && go()} />
        </label></div></div>
        <p class="note">{phase.error ?? 'このブラウザにだけ保存します。'}</p>
        <button class="btn primary wide press" style="margin-top:18px" onClick={go}><span class="lbl">つなぐ</span></button>
      </div></div>
    );
  }

  const stepIdx = phase.s === 'fail' ? phase.at : phase.s === 's1' ? 0 : phase.s === 's2' ? 1 : 2;
  const title = phase.s === 'fail' ? phase.title : phase.s === 's1' ? 'Pi につないでいます' : phase.s === 's2' ? '本人を確かめています' : 'つながりました';
  const host = base ? new URL(base).host : '';
  return (
    <div class="conn" data-s={phase.s}>
      <div class="conn-box">
        <div class="conn-ico">
          <span class="radar" /><span class="radar r1" /><span class="radar r2" /><span class="radar r3" />
          <span class="okc"><svg viewBox="0 0 24 24"><path d="M5 12.5l4.5 4.5L19 7.5" /></svg></span>
          <span class="ngc"><svg viewBox="0 0 24 24"><path d="M7.5 7.5l9 9M16.5 7.5l-9 9" /></svg></span>
        </div>
        <div class="conn-txt"><b>{title}</b><small>{phase.s === 'done' ? `${phase.login} として` : phase.s === 'fail' ? '' : host}</small></div>
        <div class="steps">
          {[0, 1, 2].map((i) => (
            <i class={phase.s === 'fail' ? (i < stepIdx ? 'go' : i === stepIdx ? 'ng' : '') : i <= stepIdx ? 'go' : ''} />
          ))}
        </div>
        <div class={`fold ${phase.s === 'fail' ? 'open' : ''}`}><div class="more">
          <p>{phase.s === 'fail' ? phase.detail : ''}</p>
          <button class="btn wide press" onClick={() => setAttempt((a) => a + 1)}>もう一度</button>
          <button class="btn wide press" style="margin-top:8px" onClick={() => { forgetUrl(); setUrl(''); setPhase({ s: 'setup' }); }}>URL を入れ直す</button>
        </div></div>
      </div>
    </div>
  );
}
