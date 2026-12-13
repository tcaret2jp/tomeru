import { ImportFailure, type KindleReader, type KindleSnapshot } from '../importer.js';
import type { HighlightColor, KindleBook, KindleHighlight } from './types.js';
import { collectLibrary, fetchAnnotationsPage, type RawHighlight } from './notebook-page.js';
import { type AmazonSession, isNotebookUrl, isSignInUrl, NOTEBOOK_URL } from './session.js';

const COLORS: Array<[RegExp, HighlightColor]> = [
  [/yellow|黄/i, 'yellow'],
  [/blue|青/i, 'blue'],
  [/pink|ピンク/i, 'pink'],
  [/orange|オレンジ/i, 'orange'],
];

/** Colour, location and page from a header such as "Yellow highlight | Location: 1,234" (also the Japanese page). */
export function parseHeader(header: string): Pick<KindleHighlight, 'color' | 'location' | 'page'> {
  const out: Pick<KindleHighlight, 'color' | 'location' | 'page'> = {};
  const color = COLORS.find(([re]) => re.test(header));
  if (color) out.color = color[1];
  const loc = /(?:Location|位置)\s*[:：]?\s*([\d,]+)/i.exec(header);
  if (loc?.[1]) out.location = Number(loc[1].replace(/,/g, ''));
  const page = /(?:Page|ページ)\s*[:：]?\s*(\d+)/i.exec(header);
  if (page?.[1]) out.page = Number(page[1]);
  return out;
}

export function toHighlight(asin: string, raw: RawHighlight): KindleHighlight {
  const h: KindleHighlight = { id: raw.id, asin, text: raw.text, ...parseHeader(raw.header) };
  if (raw.note) h.note = raw.note;
  return h;
}

function cleanAuthor(raw: string): string {
  return raw.replace(/^(By|著者)\s*[:：]\s*/i, '').trim();
}

/** The cover must be an https URL; anything else is dropped. */
function cleanCover(raw: string): string | undefined {
  return /^https:\/\//.test(raw) ? raw : undefined;
}

export interface NotebookReaderOptions {
  session: AmazonSession;
  /** Pause between books, so Amazon is not hit in a burst. */
  pauseMs?: number;
  /** Most pages read for one book; guards against a page that never ends. */
  maxPagesPerBook?: number;
}

/** Reads the owner's highlights from the signed-in notebook page with the saved Amazon session. */
export function createNotebookReader(opts: NotebookReaderOptions): KindleReader {
  const pauseMs = opts.pauseMs ?? 1500;
  const maxPages = opts.maxPagesPerBook ?? 200;
  const sleep = (ms: number) => new Promise<void>((r) => setTimeout(r, ms));
  return {
    read: (signal) =>
      opts.session.exclusive(async (launch) => {
        const browser = await launch({ headless: true }).catch((err: unknown) => {
          throw new ImportFailure('Could not open the browser. Is Chromium installed?', { cause: err });
        });
        // Cancelling closes the browser, which also ends a request that is stuck inside the page.
        const stop = () => void browser.close();
        signal.addEventListener('abort', stop, { once: true });
        try {
          if (signal.aborted) throw new ImportFailure('The import was stopped or took too long.');
          let { url, status } = await browser.goto(NOTEBOOK_URL);
          // Signed out: try to sign in again first. Only a login that cannot be fixed is reported.
          if (isSignInUrl(url) && (await opts.session.recover(browser))) ({ url, status } = await browser.goto(NOTEBOOK_URL));
          if (isSignInUrl(url)) {
            opts.session.report('needs_login');
            throw new ImportFailure('Signed out of Amazon. Run the login command on the Pi again.');
          }
          if (!isNotebookUrl(url) || status < 200 || status >= 400) throw new ImportFailure('Amazon did not show the notebook page.');
          opts.session.report('signed_in');

          const library = await browser.evaluate(collectLibrary);
          if (!library.complete) throw new ImportFailure('Could not load the whole Kindle library. Nothing was imported; it will be tried again.');
          const rawBooks = library.books;
          const books: KindleBook[] = [];
          for (const b of rawBooks) {
            if (!b.asin || !b.title) continue;
            const book: KindleBook = { asin: b.asin, title: b.title };
            const author = cleanAuthor(b.author);
            if (author) book.author = author;
            const cover = cleanCover(b.coverUrl);
            if (cover) book.coverUrl = cover;
            books.push(book);
          }

          const highlights: KindleHighlight[] = [];
          const fullyRead = new Map<string, Set<string>>();
          for (const [i, book] of books.entries()) {
            if (signal.aborted) throw new ImportFailure('The import was stopped or took too long.');
            if (i > 0) await sleep(pauseMs);
            const ids = new Set<string>();
            let token = '';
            let limitState = '';
            let complete = false;
            let truncated = false;
            for (let page = 0; page < maxPages; page++) {
              const p = await browser.evaluate(fetchAnnotationsPage, { asin: book.asin, token, limitState });
              if (!p.valid) throw new ImportFailure('Amazon returned something that is not a page of highlights. Nothing was imported.');
              if (p.withoutId > 0) throw new ImportFailure('The Kindle page looks different from what Tomeru expects. Nothing was imported.');
              for (const raw of p.highlights) {
                if (ids.has(raw.id)) continue;
                ids.add(raw.id);
                highlights.push(toHighlight(book.asin, raw));
              }
              truncated ||= p.truncated;
              if (!p.nextToken) {
                complete = true;
                break;
              }
              token = p.nextToken;
              limitState = p.limitState;
            }
            // A book is "read to the end" only when it paged out cleanly, nothing was cut for export
            // limits, and highlights were found. An empty read could be a changed page, and
            // marking it complete would archive that book's highlights in Notion.
            if (complete && !truncated && ids.size > 0) fullyRead.set(book.asin, ids);
          }
          const snapshot: KindleSnapshot = { books, highlights, fullyRead };
          return snapshot;
        } finally {
          signal.removeEventListener('abort', stop);
          await browser.close();
        }
      }),
  };
}
