import type { ImportFrequency, Settings as S } from '@marginalia/shared';
import { useEffect, useState } from 'preact/hooks';
import { ApiFailure } from '../lib/api.js';
import { useApp } from '../lib/ctx.js';
import { FREQ_LABEL, isNotionId } from '../lib/format.js';
import { Icon } from '../icons.js';
import { forgetUrl } from './Connect.js';

export function Settings({ active }: { active: boolean }) {
  const { client, login, toast, lost } = useApp();
  const [s, setS] = useState<S | undefined>();
  const [menu, setMenu] = useState(false);
  const [state, setState] = useState<'idle' | 'busy' | 'done'>('idle');

  useEffect(() => {
    if (!active) return;
    client.settings().then(setS, (e) => { if (e instanceof ApiFailure && e.kind === 'unreachable') lost(); });
  }, [active]);
  if (!s) return <section class={`view ${active ? 'on' : ''}`}><h1 class="title">設定</h1></section>;

  const setId = (k: 'booksDataSourceId' | 'highlightsDataSourceId', v: string) => setS({ ...s, notion: { ...s.notion, [k]: v.trim() } });
  const bad = (v: string) => v !== '' && !isNotionId(v);
  const invalid = bad(s.notion.booksDataSourceId) || bad(s.notion.highlightsDataSourceId);
  const save = async () => {
    if (invalid || state !== 'idle') return;
    setState('busy');
    try {
      setS(await client.saveSettings({ importFrequency: s.importFrequency, notion: s.notion }));
      setState('done'); toast('保存しました'); setTimeout(() => setState('idle'), 1000);
    } catch (e) {
      setState('idle');
      toast(e instanceof ApiFailure && e.detail ? e.detail : '保存できませんでした', { icon: 'alert' });
    }
  };
  return (
    <section class={`view ${active ? 'on' : ''}`} id="v-settings">
      <h1 class="title">設定</h1>
      <h3 class="h" style="margin-top:0">取り込み</h3>
      <div class="card props">
        <div class="prop"><div class="k"><Icon name="refresh" />頻度</div>
          <div class="v edit sel" tabIndex={0} onClick={() => setMenu((m) => !m)}>
            <span class="tag">{FREQ_LABEL[s.importFrequency]}</span>
            <div class={`menu ${menu ? 'on' : ''}`}>
              {(Object.keys(FREQ_LABEL) as ImportFrequency[]).map((k) => (
                <button class={k === s.importFrequency ? 'on' : ''} onClick={(e) => { e.stopPropagation(); setMenu(false); setS({ ...s, importFrequency: k }); }}>
                  <span class="tag">{FREQ_LABEL[k]}</span><svg class="i ok" viewBox="0 0 24 24"><path d="M5 12.5l4.5 4.5L19 7.5" /></svg></button>
              ))}
            </div></div></div>
        <div class="prop"><div class="k"><Icon name="moon" />深夜</div><div class="v"><span class="tag">2:00〜7:00 は止める</span></div></div>
      </div>
      <h3 class="h">書き出し先（Notion のデータソース ID）</h3>
      <div class="card props">
        {([['booksDataSourceId', 'DB_Book'], ['highlightsDataSourceId', 'DB_Highlight']] as const).map(([k, label]) => (
          <div class="prop"><div class="k"><Icon name="table" />{label}</div>
            <label class="v edit"><input placeholder="未設定" value={s.notion[k]} aria-invalid={bad(s.notion[k])} autoComplete="off" onInput={(e) => setId(k, e.currentTarget.value)} /></label></div>
        ))}
      </div>
      {invalid && <p class="note" style="color:var(--warn)">ID は 32 桁の英数字（ハイフンありでも可）です。</p>}
      <h3 class="h">Pi</h3>
      <div class="card props">
        <div class="prop"><div class="k"><Icon name="link" />URL</div><div class="v" style="word-break:break-all">{client.base}</div></div>
        <div class="prop"><div class="k"><Icon name="user" />本人</div><div class="v" style="color:var(--sub)">{login}（Tailscale）</div></div>
      </div>
      <p class="note">URL はこのブラウザにだけ保存します。Notion のトークンは Pi の中で設定します。</p>
      <div class="btnrow">
        <button class={`btn primary press ${state === 'busy' ? 'busy' : state === 'done' ? 'done' : ''}`} disabled={invalid || state !== 'idle'} onClick={save}>
          <span class="lbl">保存</span><span class="spin"><span /></span>
          <span class="ck"><svg class="i" viewBox="0 0 24 24" style="stroke-width:2.4"><path d="M5 12.5l4.5 4.5L19 7.5" /></svg></span></button>
        <button class="btn press" onClick={() => { forgetUrl(); location.reload(); }}>Pi の URL を忘れる</button>
      </div>
    </section>
  );
}
