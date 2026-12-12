/**
 * The two functions that run inside the notebook page (read.amazon.co.jp/notebook).
 * Playwright sends them to the browser as source text, so each must stand alone:
 * no imports, no helpers from this file. They only collect raw text; turning it
 * into highlights happens in reader.ts, where it can be tested.
 */

export interface RawBook {
  asin: string;
  title: string;
  author: string;
  coverUrl: string;
}

export interface RawHighlight {
  id: string;
  header: string;
  text: string;
  note: string;
}

export interface RawAnnotationsPage {
  highlights: RawHighlight[];
  /** Highlight blocks found whose Amazon ID could not be worked out. */
  withoutId: number;
  /** False when the response lacks the markers every real annotations page has (it is not a page of highlights). */
  valid: boolean;
  /** '' when this was the last page. */
  nextToken: string;
  limitState: string;
  /** True when Amazon says some highlights were left out for export limits. */
  truncated: boolean;
}

export interface RawLibrary {
  books: RawBook[];
  /** False when the list could not be loaded to its end, so some books may be missing. */
  complete: boolean;
}

/** Scrolls the library list until every book is loaded, then reads it. */
export async function collectLibrary(): Promise<RawLibrary> {
  const count = () => document.querySelectorAll('.kp-notebook-library-each-book').length;
  const more = () => {
    const el = document.querySelector<HTMLInputElement>('.kp-notebook-library-next-page-start');
    return !!el && el.value !== '';
  };
  for (let i = 0; i < 200 && more(); i++) {
    const before = count();
    const list = document.querySelector('#kp-notebook-library');
    (list?.lastElementChild ?? document.body).scrollIntoView();
    for (let t = 0; t < 40 && count() === before && more(); t++) await new Promise((r) => setTimeout(r, 250));
    if (count() === before) break;
  }
  const books = [...document.querySelectorAll('.kp-notebook-library-each-book')].map((el) => ({
    asin: el.id,
    title: el.querySelector('h2')?.textContent?.trim() ?? '',
    author: el.querySelector('p')?.textContent?.trim() ?? '',
    coverUrl: el.querySelector('img')?.getAttribute('src') ?? '',
  }));
  return { books, complete: !more() };
}

/** Fetches one page of a book's highlights the way the notebook page itself does, and reads it. */
export async function fetchAnnotationsPage(arg: { asin: string; token: string; limitState: string }): Promise<RawAnnotationsPage> {
  const qs = new URLSearchParams();
  qs.set('asin', arg.asin);
  qs.set('contentLimitState', arg.limitState);
  if (arg.token) qs.set('token', arg.token);
  const res = await fetch('/notebook?' + qs.toString(), { credentials: 'same-origin' });
  if (!res.ok) throw new Error('notebook ' + res.status);
  const doc = new DOMParser().parseFromString(await res.text(), 'text/html');
  // Highlight and note bodies keep their inner spacing exactly (Notion compares them); only headers are tidied.
  const body = (el: Element | null) => (el?.textContent ?? '').trim();
  const header = (el: Element | null) => body(el).replace(/\s+/g, ' ');
  const generic = /^(highlight|note|annotation|kp-|a-|empty-|delete|edit|add)/i;
  const highlights: RawHighlight[] = [];
  const seen = new Set<string>();
  let withoutId = 0;
  for (const span of doc.querySelectorAll('[id="highlight"]')) {
    let box: Element | null = span.parentElement;
    while (box && (!box.id || generic.test(box.id))) box = box.parentElement;
    // The wrapper must belong to this highlight alone, and its ID must not repeat on the page.
    if (!box || box.querySelectorAll('[id="highlight"]').length !== 1 || seen.has(box.id)) {
      withoutId++;
      continue;
    }
    seen.add(box.id);
    highlights.push({
      id: box.id,
      header: header(box.querySelector('[id="annotationHighlightHeader"]')),
      text: body(span),
      note: body(box.querySelector('[id="note"]')),
    });
  }
  const val = (sel: string) => doc.querySelector<HTMLInputElement>(sel)?.value ?? '';
  const summary = doc.querySelector('#kp-notebook-hidden-annotations-summary');
  return {
    highlights,
    withoutId,
    valid: !!doc.querySelector('.kp-notebook-content-limit-state') && !!doc.querySelector('.kp-notebook-annotations-next-page-start'),
    nextToken: val('.kp-notebook-annotations-next-page-start'),
    limitState: val('.kp-notebook-content-limit-state'),
    truncated: !!summary && !summary.classList.contains('aok-hidden'),
  };
}
