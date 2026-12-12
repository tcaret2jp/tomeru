import { useCallback, useEffect, useRef, useState } from 'preact/hooks';
import { AppCtx, type Ctx, type ToastOptions } from './lib/ctx.js';
import type { PiClient } from './lib/api.js';
import { Icon, type IconName } from './icons.js';
import { Add } from './views/Add.js';
import { Connect } from './views/Connect.js';
import { Settings } from './views/Settings.js';
import { Status } from './views/Status.js';

type Tab = 'add' | 'status' | 'settings';
const TABS: Tab[] = ['add', 'status', 'settings'];
const TAB_ICON: Record<Tab, IconName> = { add: 'edit', status: 'pulse', settings: 'sliders' };
const TAB_LABEL: Record<Tab, string> = { add: '足す', status: '状態と履歴', settings: '設定' };

interface ToastItem { id: number; message: string; options: ToastOptions; out: boolean }

export function App() {
  const [session, setSession] = useState<{ client: PiClient; login: string } | undefined>();
  const [tab, setTab] = useState<Tab>('add');
  const [toasts, setToasts] = useState<ToastItem[]>([]);
  const [pip, setPip] = useState<'warn' | 'upd' | null>(null);
  const next = useRef(1);
  const [lostConn, setLostConn] = useState(false);

  const toast = useCallback((message: string, options: ToastOptions = {}) => {
    const id = next.current++;
    setToasts((t) => [...t, { id, message, options, out: false }]);
    const hide = () => setToasts((t) => t.map((x) => (x.id === id ? { ...x, out: true } : x)));
    setTimeout(hide, options.undo ? 4500 : 2600);
    setTimeout(() => setToasts((t) => t.filter((x) => x.id !== id)), (options.undo ? 4500 : 2600) + 320);
  }, []);

  useEffect(() => {
    const key = (e: KeyboardEvent) => {
      if ((e.metaKey || e.ctrlKey) && /^[1-3]$/.test(e.key)) { e.preventDefault(); setTab(TABS[Number(e.key) - 1]!); }
    };
    addEventListener('keydown', key);
    return () => removeEventListener('keydown', key);
  }, []);
  useEffect(() => { scrollTo({ top: 0 }); }, [tab]);

  if (!session || lostConn) {
    return <Connect onReady={(client, login) => { setLostConn(false); setSession({ client, login }); }} />;
  }
  const ctx: Ctx = { client: session.client, login: session.login, toast, lost: () => setLostConn(true) };
  return (
    <AppCtx.Provider value={ctx}>
      <main id="app">
        <Add active={tab === 'add'} />
        <Status active={tab === 'status'} onPip={setPip} />
        <Settings active={tab === 'settings'} />
      </main>
      <nav class="dock">
        <span class="ind" style={{ transform: `translateX(${TABS.indexOf(tab) * 46}px)` }} />
        {TABS.map((t) => (
          <button class={tab === t ? 'on' : ''} title={`${TAB_LABEL[t]}（⌘${TABS.indexOf(t) + 1}）`} aria-label={TAB_LABEL[t]} onClick={() => setTab(t)}>
            <Icon name={TAB_ICON[t]} />
            {t === 'status' && <span class={`pip ${pip ? 'on' : ''} ${pip === 'upd' ? 'upd' : ''}`} />}
          </button>
        ))}
      </nav>
      <div class="toasts">
        {toasts.map((t) => (
          <div class={`toast ${t.out ? 'out' : ''}`} key={t.id}>
            <Icon name={t.options.icon ?? 'check'} /><span>{t.message}</span>
            {t.options.undo && <button onClick={() => { t.options.undo!(); setToasts((x) => x.filter((y) => y.id !== t.id)); }}>元に戻す</button>}
          </div>
        ))}
      </div>
    </AppCtx.Provider>
  );
}
