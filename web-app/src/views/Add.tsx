import type { BookSummary } from '@marginalia/shared';
import { useEffect, useRef, useState } from 'preact/hooks';
import { ApiFailure } from '../lib/api.js';
import { store } from '../lib/store.js';
import { useApp } from '../lib/ctx.js';
import { hhmm } from '../lib/format.js';
import { Icon, type IconName } from '../icons.js';
import { BookSheet } from './BookSheet.js';

interface Saved { id: string; text: string; book: string; page?: number; at: string; tags: string[]; gone?: boolean }
const RECENT = 'marginalia.recent';
const BOOK = 'marginalia.book';
const TAGS = ['考え方', '仕事', '引用したい', 'あとで読む'];
const MAX_CHARS = 100_000;

const loadRecent = (): Saved[] => {
  try {
    const all = JSON.parse(store.get(RECENT) ?? '[]') as Saved[];
    const today = new Date().toDateString();
    return all.filter((s) => new Date(s.at).toDateString() === today).slice(0, 30);
  } catch { return []; }
};
const newClientId = () => crypto.randomUUID().replace(/-/g, '');

const SLASH: { k: string; name: string; sub: string; icon: IconName }[] = [
  { k: 'book', name: '本を変える', sub: 'Book', icon: 'book' },
  { k: 'page', name: 'ページ番号', sub: 'Page', icon: 'hash' },
  { k: 'note', name: 'メモ', sub: 'Note', icon: 'lines' },
  { k: 'tag', name: 'タグ', sub: 'Tags', icon: 'tag' },
];

export function Add({ active }: { active: boolean }) {
  const { client, toast } = useApp();
  const [book, setBook] = useState<BookSummary | undefined>(() => { try { return JSON.parse(store.get(BOOK) ?? 'null') ?? undefined; } catch { return undefined; } });
  const [text, setText] = useState('');
  const [page, setPage] = useState('');
  const [note, setNote] = useState('');
  const [tags, setTags] = useState<Set<string>>(new Set());
  const [sheet, setSheet] = useState(false);
  const [state, setState] = useState<'idle' | 'busy' | 'done'>('idle');
  const [recent, setRecent] = useState<Saved[]>(loadRecent);
  const [slashIdx, setSlashIdx] = useState(0);
  const area = useRef<HTMLTextAreaElement>(null);
  const pageIn = useRef<HTMLInputElement>(null);
  const noteIn = useRef<HTMLInputElement>(null);
  const tagsEl = useRef<HTMLDivElement>(null);
  // One id per draft: a retry after a lost reply is recognised by the Pi and not added twice.
  const clientId = useRef(newClientId());

  const slashQ = /(?:^|\s)\/([^\s/]*)$/.exec(text)?.[1] ?? null;
  const slashList = slashQ === null ? [] : SLASH.filter((x) => (x.name + x.sub).toLowerCase().includes(slashQ.toLowerCase()));
  // Command text is removed only while the command menu is open.
  const body = (slashList.length ? text.replace(/\/[^\s/]*$/, '') : text).trim();
  const pageNum = page.trim() === '' ? undefined : Number(page);
  const pageBad = pageNum !== undefined && (!Number.isInteger(pageNum) || pageNum < 1 || pageNum > 100_000);

  // A different draft is a different request: never reuse an id for edited content.
  useEffect(() => { clientId.current = newClientId(); }, [text, page, note, tags, book]);
  useEffect(() => { store.set(RECENT, JSON.stringify(recent)); }, [recent]);
  useEffect(() => { const a = area.current; if (a) { a.style.height = 'auto'; a.style.height = `${Math.max(150, a.scrollHeight)}px`; } }, [text]);
  useEffect(() => { if (active) setTimeout(() => area.current?.focus({ preventScroll: true }), 300); }, [active]);

  const pick = (b: BookSummary) => { setBook(b); store.set(BOOK, JSON.stringify(b)); setSheet(false); setTimeout(() => area.current?.focus({ preventScroll: true }), 400); };
  const runSlash = (k: string) => {
    setText((t) => t.replace(/\/[^\s/]*$/, '')); setSlashIdx(0);
    if (k === 'book') setSheet(true);
    else if (k === 'page') pageIn.current?.focus();
    else if (k === 'note') noteIn.current?.focus();
    else tagsEl.current?.querySelector<HTMLElement>('.tag')?.focus();
  };

  const save = async () => {
    if (!body || !book || state !== 'idle' || pageBad) return;
    if (body.length > MAX_CHARS) return toast('長すぎます', { icon: 'alert' });
    setState('busy');
    const sentText = text, sentPage = page, sentNote = note;
    try {
      const r = await client.addHighlight({ bookId: book.id, text: body, page: pageNum, note: note.trim() || undefined, tags: [...tags], clientId: clientId.current });
      const item: Saved = { id: r.id, text: body, book: book.title, page: pageNum, at: new Date().toISOString(), tags: [...tags] };
      setRecent((l) => [item, ...l.filter((x) => x.id !== r.id)].slice(0, 30));
      // Clear only what is still what was sent (it may have been edited while saving).
      setText((x) => (x === sentText ? '' : x)); setPage((x) => (x === sentPage ? '' : x)); setNote((x) => (x === sentNote ? '' : x));
      setState('done');
      toast('DB_Highlight に足しました', { undo: () => undo(item, body) });
      setTimeout(() => { setState('idle'); area.current?.focus({ preventScroll: true }); }, 900);
    } catch (e) {
      setState('idle');
      if (e instanceof ApiFailure && e.kind === 'unreachable') { toast('つながらないので足せませんでした。文はそのまま残してあります', { icon: 'cloud' }); }
      else toast(e instanceof ApiFailure && e.detail ? e.detail : '足せませんでした', { icon: 'alert' });
    }
  };
  const undo = async (item: Saved, original: string) => {
    try {
      await client.undoHighlight(item.id);
      setRecent((l) => l.filter((x) => x.id !== item.id));
      setText((t) => (t.trim() === '' ? original : t));
      area.current?.focus();
    } catch { toast('元に戻せませんでした', { icon: 'alert' }); }
  };

  return (
    <section class={`view ${active ? 'on' : ''}`} id="v-add">
      <h1 class="title">ハイライト</h1>
      <div class="card props">
        <div class="prop"><div class="k"><Icon name="book" />Book</div>
          <button class="v edit" style="text-align:left;cursor:pointer" onClick={() => setSheet(true)}>
            {book ? <span class="rel"><span class="cv" /><b>{book.title}</b></span> : <span style="color:var(--faint)">本を選ぶ</span>}</button></div>
        <div class="prop"><div class="k"><Icon name="hash" />Page</div>
          <label class="v edit"><input ref={pageIn} inputMode="numeric" placeholder="空" value={page} aria-invalid={pageBad} onInput={(e) => setPage(e.currentTarget.value)} /></label></div>
        <div class="prop"><div class="k"><Icon name="lines" />Note</div>
          <label class="v edit"><input ref={noteIn} placeholder="空" value={note} onInput={(e) => setNote(e.currentTarget.value)} /></label></div>
        <div class="prop"><div class="k"><Icon name="tag" />Tags</div>
          <div class="v" ref={tagsEl}>{TAGS.map((t) => (
            <button class={`tag opt ${tags.has(t) ? 'on' : ''}`} onClick={() => setTags((s) => { const n = new Set(s); n.has(t) ? n.delete(t) : n.add(t); return n; })}>{t}</button>
          ))}</div></div>
      </div>
      <div class="body">
        <textarea id="hl" ref={area} placeholder="ハイライトを入力、/ でコマンド" value={text}
          onInput={(e) => { setText(e.currentTarget.value); setSlashIdx(0); }}
          onKeyDown={(e) => {
            if ((e.metaKey || e.ctrlKey) && e.key === 'Enter') { e.preventDefault(); save(); return; }
            if (!slashList.length) return;
            if (e.key === 'ArrowDown' || e.key === 'ArrowUp') { e.preventDefault(); setSlashIdx((i) => (i + (e.key === 'ArrowDown' ? 1 : -1) + slashList.length) % slashList.length); }
            else if (e.key === 'Enter') { e.preventDefault(); runSlash(slashList[Math.min(slashIdx, slashList.length - 1)]!.k); }
            else if (e.key === 'Escape') setText((t) => t.replace(/\/[^\s/]*$/, ''));
          }} />
        <div class={`slash ${slashList.length ? 'on' : ''}`} onMouseDown={(e) => e.preventDefault()}>
          <div class="lab">プロパティ</div>
          {slashList.map((x, i) => (
            <button class={i === slashIdx ? 'cur' : ''} onClick={() => runSlash(x.k)}><span class="ic"><Icon name={x.icon} /></span><span>{x.name}<small>{x.sub}</small></span></button>
          ))}
        </div>
      </div>
      <div class="actions">
        <span class="count">{text.length} 文字</span>
        <span class="kbd">⌘ Enter</span>
        <button class={`btn primary press ${state === 'busy' ? 'busy' : state === 'done' ? 'done' : ''}`} disabled={!body || !book || pageBad || state !== 'idle'} onClick={save}>
          <span class="lbl">足す</span><span class="spin"><span /></span>
          <span class="ck"><svg class="i" viewBox="0 0 24 24" style="stroke-width:2.4"><path d="M5 12.5l4.5 4.5L19 7.5" /></svg></span>
        </button>
      </div>
      {pageBad && <p class="note">Page は 1 以上の整数にしてください。</p>}
      <h3 class="h">今日 <span>{recent.length} 件</span></h3>
      <div class="quotes">
        {recent.map((r) => (
          <div class="quote" key={r.id}>
            <p>{r.text}</p>
            <div class="m"><span>{r.book}</span>{r.page && <span>p.{r.page}</span>}<span>{hhmm(new Date(r.at))}</span>
              {r.tags.map((t) => <span class="tag" style="height:22px;font-size:12px;padding:0 8px">{t}</span>)}
              <span class="st sent"><Icon name="check" />Notion</span></div>
          </div>
        ))}
      </div>
      <BookSheet open={sheet} current={book?.id} onPick={pick} onClose={() => setSheet(false)} />
    </section>
  );
}
