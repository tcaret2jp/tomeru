import type { HistoryEntry, StatusResponse } from '@marginalia/shared';
import { useEffect, useRef, useState } from 'preact/hooks';
import { ApiFailure } from '../lib/api.js';
import { useApp } from '../lib/ctx.js';
import { FREQ_LABEL, groupByDay, healthOf, hhmm, nextLabel, whenLabel } from '../lib/format.js';
import { Icon } from '../icons.js';

const PAGE = 5;

export function Status({ active, onPip }: { active: boolean; onPip: (p: 'warn' | 'upd' | null) => void }) {
  const { client, toast, lost } = useApp();
  const [st, setSt] = useState<StatusResponse | undefined>();
  const [hist, setHist] = useState<HistoryEntry[]>([]);
  const [more, setMore] = useState(false);
  const [freq, setFreq] = useState<string>('');
  const [running, setRunning] = useState(false);
  const wasRunning = useRef(false);
  const histLen = useRef(0);
  histLen.current = hist.length;

  const [paging, setPaging] = useState(false);
  const gen = useRef(0);

  const load = async (reset: boolean, mine = gen.current) => {
    try {
      const [s, h, cfg] = await Promise.all([client.status(), client.history({ limit: PAGE }), client.settings()]);
      if (mine !== gen.current) return; // left the tab, or a newer load started
      setSt(s); setFreq(FREQ_LABEL[cfg.importFrequency]);
      // Polling must not throw away pages the user loaded.
      if (reset || histLen.current <= PAGE) { setHist(h.entries); setMore(h.hasMore); }
      const run = s.importing.running;
      if (wasRunning.current && !run) toast(s.lastImport?.ok ? '取り込みが終わりました' : '取り込めませんでした', s.lastImport?.ok ? undefined : { icon: 'alert' });
      wasRunning.current = run; setRunning(run);
      onPip(s.amazon === 'needs_login' || (s.lastImport && !s.lastImport.ok) ? 'warn' : s.update ? 'upd' : null);
    } catch (e) { if (mine === gen.current && e instanceof ApiFailure && e.kind === 'unreachable') lost(); }
  };
  useEffect(() => {
    if (!active) return;
    const mine = ++gen.current;
    let timer: ReturnType<typeof setTimeout>;
    const loop = async (first: boolean) => {
      await load(first, mine);
      if (mine === gen.current) timer = setTimeout(() => loop(false), wasRunning.current ? 2000 : 15000);
    };
    loop(true);
    return () => { gen.current++; clearTimeout(timer); };
  }, [active]);

  const loadMore = async () => {
    const last = hist[hist.length - 1];
    if (!last || paging) return;
    setPaging(true);
    try { const h = await client.history({ limit: PAGE, before: last.id }); setHist((c) => [...c, ...h.entries.filter((e) => !c.some((x) => x.id === e.id))]); setMore(h.hasMore); }
    catch { toast('履歴を読み込めませんでした', { icon: 'alert' }); }
    finally { setPaging(false); }
  };
  const [updating, setUpdating] = useState(false);
  const checkUpdate = async () => {
    try { const r = await client.checkUpdate(); toast(r.latest ? `${r.latest} があります` : '最新です'); void load(true); }
    catch { toast('確かめられませんでした', { icon: 'alert' }); }
  };
  const startUpdate = async () => {
    setUpdating(true);
    try { await client.startUpdate(); toast('アップデートを始めました。Pi が再起動します'); }
    catch (e) { setUpdating(false); toast(e instanceof ApiFailure && e.detail ? e.detail : 'アップデートを始められませんでした', { icon: 'alert' }); }
  };
  const importNow = async () => {
    try { await client.importNow(); setRunning(true); wasRunning.current = true; void load(true); }
    catch (e) { toast(e instanceof ApiFailure && e.kind === 'busy' ? 'いま取り込み中です' : '取り込みを始められませんでした', { icon: 'alert' }); }
  };

  if (!st) return <section class={`view ${active ? 'on' : ''}`}><h1 class="title">状態</h1><div class="sk" style="height:184px;border-radius:14px" /></section>;
  const now = new Date();
  const h = healthOf(st, now);
  const last = st.lastImport;
  const imp = last?.kind === 'import' ? last : undefined;
  const groups = groupByDay(hist, now);
  return (
    <section class={`view ${active ? 'on' : ''}`} id="v-status">
      <h1 class="title">状態</h1>
      {st.amazon === 'needs_login' && (
        <div class="callout warn"><span class="ic"><Icon name="alert" /></span><div><b>Amazon のログインが切れています</b><p>Pi で入り直すと、取り込みが再開します。</p></div></div>
      )}
      {st.update && (
        <div class="updsec"><span class="udot" /><span class="ut">新しいバージョン <span class="uv">{st.update.latest}</span> があります</span></div>
      )}
      <div class="callout hero">
        <span class={`stico ${h.cls}`}><Icon name={h.cls === 'warn' ? 'alert' : h.cls === 'idle' ? (st.next.reason === 'off' ? 'pause' : 'moon') : 'check'} /></span>
        <div><b>{h.label}</b><p>{h.sub}</p></div>
      </div>
      <div class="nums">
        <div><b class="num">{imp?.added ?? 0}</b><small>追加</small></div>
        <div><b class="num">{imp?.updated ?? 0}</b><small>更新</small></div>
        <div><b class="num">{imp?.archived ?? 0}</b><small>Archived?</small></div>
      </div>
      <div class="card props">
        <div class="prop"><div class="k"><Icon name="clock" />前回</div>
          <div class="v">{last ? <>{whenLabel(last.at, now)}<span class={`tag ${last.ok ? 'ok' : 'ng'}`} style="margin-left:4px">{last.ok ? '成功' : '失敗'}</span></> : 'まだありません'}</div></div>
        <div class="prop"><div class="k"><Icon name="cal" />次回</div>
          <div class="v">{nextLabel(st.next.at, st.next.reason, now)}{st.next.reason !== 'off' && <span class="tag" style="margin-left:4px">{freq}</span>}</div></div>
        <div class="prop"><div class="k"><Icon name="key" />Amazon</div>
          <div class="v"><span style={{ color: st.amazon === 'needs_login' ? 'var(--warn)' : 'inherit' }}>
            {st.amazon === 'signed_in' ? 'ログイン中' : st.amazon === 'needs_login' ? '切れています' : '未確認'}</span></div></div>
        <div class="prop"><div class="k"><Icon name="layers" />Version</div>
          <div class="v"><span class="vrow"><span>v{st.version}</span>{st.update ? <button class="pbtn" disabled={updating} onClick={startUpdate} aria-label={`${st.update.latest} にアップデート`}><Icon name="up" />{st.update.latest}</button> : <button class="icbtn" onClick={checkUpdate} aria-label="新しいバージョンを確かめる"><Icon name="refresh" /></button>}</span></div></div>
      </div>
      {last && !last.ok && last.error && <p class="note" style="color:var(--warn)">{last.error}</p>}
      <div class="btnrow">
        <button class={`btn primary press ${running ? 'running' : ''}`} disabled={running} onClick={importNow}><span class="bar" /><Icon name="refresh" /><span>{running ? '取り込み中' : '今すぐ取り込む'}</span></button>
      </div>
      <div class="histsec" style="min-height:0">
        <h2 class="sticky-h" style="top:0"><span class="lbl">履歴</span></h2>
        <div class="card tblwrap"><table class="tbl">
          <thead><tr><th>時刻</th><th>結果</th><th class="n">追加</th><th class="n">更新</th><th class="n">Arch.</th></tr></thead>
          <tbody>
            {groups.map((g) => (
              <>
                <tr class="grp"><td colSpan={5}>{g.label}</td></tr>
                {g.entries.map((e) => e.kind === 'update' ? (
                  <tr key={e.id}><td class="t">{hhmm(new Date(e.at))}</td>
                    <td colSpan={4} class="upd">{e.rolledBack ? `アップデート失敗 ${e.from} に戻しました` : `アップデート ${e.from} → ${e.to}`}</td></tr>
                ) : (
                  <tr key={e.id}><td class="t">{hhmm(new Date(e.at))}</td>
                    <td><span class="res"><span class={`dot ${e.ok ? '' : 'warn'}`} />{e.ok ? '成功' : '失敗'}</span>{e.error && <span class="why">{e.error}</span>}</td>
                    {[e.added, e.updated, e.archived].map((n) => <td class={`n ${n ? '' : 'zero'}`}>{n}</td>)}</tr>
                ))}
              </>
            ))}
          </tbody></table>
          {hist.length === 0 && <p class="note" style="text-align:center">まだ履歴がありません</p>}
          {more && <button class="more-btn" onClick={loadMore}><span class="ar">↓</span> さらに読み込む</button>}
        </div>
        <p class="note">90 日分を Pi に保存しています。</p>
      </div>
    </section>
  );
}
