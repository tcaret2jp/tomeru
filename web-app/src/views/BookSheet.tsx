import type { BookSummary } from '@marginalia/shared';
import { useEffect, useState } from 'preact/hooks';
import { ApiFailure } from '../lib/api.js';
import { useApp } from '../lib/ctx.js';
import { Icon } from '../icons.js';

/** Pick a book (search DB_Books) or add a new one. */
export function BookSheet({ open, current, onPick, onClose }: {
  open: boolean; current?: string; onPick: (b: BookSummary) => void; onClose: () => void;
}) {
  const { client, toast, lost } = useApp();
  const [q, setQ] = useState('');
  const [books, setBooks] = useState<BookSummary[] | undefined>();
  const [adding, setAdding] = useState(false);
  const [nb, setNb] = useState({ title: '', author: '', isbn: '' });
  const [busy, setBusy] = useState(false);

  useEffect(() => {
    if (!open) return;
    let alive = true;
    const t = setTimeout(() => {
      client.books(q.trim()).then(
        (b) => alive && setBooks(b),
        (e) => { if (!alive) return; if (e instanceof ApiFailure && e.kind === 'unreachable') lost(); else toast(e instanceof ApiFailure && e.detail ? e.detail : '本を読み込めませんでした', { icon: 'alert' }); },
      );
    }, q ? 250 : 0);
    return () => { alive = false; clearTimeout(t); };
  }, [open, q]);

  const create = async () => {
    if (!nb.title.trim() || busy) return nb.title.trim() ? undefined : toast('Title を入れてください', { icon: 'alert' });
    setBusy(true);
    try {
      const b = await client.addBook({ title: nb.title.trim(), author: nb.author.trim() || undefined, isbn: nb.isbn.trim() || undefined });
      setNb({ title: '', author: '', isbn: '' }); setAdding(false);
      toast('DB_Book に足しました'); onPick(b);
    } catch (e) {
      toast(e instanceof ApiFailure && e.detail ? e.detail : '本を足せませんでした', { icon: 'alert' });
    } finally { setBusy(false); }
  };

  return (
    <>
      <div class={`scrim ${open ? 'on' : ''}`} onClick={onClose} />
      <div class={`sheet ${open ? 'on' : ''}`} role="dialog" aria-label="本を選ぶ">
        <div class="grab" />
        <label class="search"><Icon name="search" size={16} />
          <input placeholder="本を検索" value={q} onInput={(e) => setQ(e.currentTarget.value)} /></label>
        <div class="lab">DB_Book</div>
        <div>
          {books?.map((b, i) => (
            <button class={`brow ${b.id === current ? 'sel' : ''}`} style={{ '--d': i }} onClick={() => onPick(b)}>
              <span class="cv" /><div class="meta"><div class="bt">{b.title}</div><div class="ba">{b.author}</div></div>
              <span class="n">{b.source}</span>
            </button>
          ))}
          {books && books.length === 0 && <p class="note" style="text-align:center;padding:12px 0">見つかりません</p>}
        </div>
        <div class={`fold ${adding ? 'open' : ''}`}><div class="nb">
          <div class="card props">
            {(['title', 'author', 'isbn'] as const).map((k) => (
              <div class="prop"><div class="k">{k === 'title' ? 'Title' : k === 'author' ? 'Author' : 'ISBN'}</div>
                <label class="v edit"><input placeholder="空" inputMode={k === 'isbn' ? 'numeric' : undefined} value={nb[k]}
                  onInput={(e) => setNb({ ...nb, [k]: e.currentTarget.value })} /></label></div>
            ))}
          </div>
          <button class="btn primary wide press" disabled={busy} onClick={create}><span class="lbl">この本を足す</span></button>
        </div></div>
        <button class="addrow" onClick={() => { setAdding(true); setNb((n) => ({ ...n, title: n.title || q })); }}><Icon name="plus" />新しい本</button>
      </div>
    </>
  );
}
