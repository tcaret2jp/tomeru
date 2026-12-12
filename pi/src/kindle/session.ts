import { chmod, mkdir, readFile } from 'node:fs/promises';
import { join } from 'node:path';
import { chromium } from 'playwright-core';
import type { AmazonState } from '@tomeru/shared';
import { writeJsonAtomic } from '../fsutil.js';

/** The page that lists a reader's highlights. Amazon sends signed-out visitors to /ap/signin instead. */
export const NOTEBOOK_URL = 'https://read.amazon.co.jp/notebook';

/** True when `url` is the notebook itself, which only a signed-in session reaches. */
export function isNotebookUrl(url: string): boolean {
  try {
    const u = new URL(url);
    return u.protocol === 'https:' && u.hostname === 'read.amazon.co.jp' && /^\/notebook\/?$/.test(u.pathname);
  } catch {
    return false;
  }
}

/** True when `url` is Amazon's sign-in page, where a signed-out visitor is sent. */
export function isSignInUrl(url: string): boolean {
  try {
    const u = new URL(url);
    return u.protocol === 'https:' && /(^|\.)amazon\.co\.jp$/.test(u.hostname) && u.pathname.startsWith('/ap/signin');
  } catch {
    return false;
  }
}

/** The little of a browser this module needs. Replaced in tests. */
export interface BrowserSession {
  /** Opens the URL and resolves with the URL reached after redirects and the HTTP status of that page. */
  goto(url: string): Promise<{ url: string; status: number }>;
  /** Resolves true once the page is at a URL `match` accepts, false when time runs out or the window closes. */
  waitForUrl(match: (url: string) => boolean, timeoutMs: number): Promise<boolean>;
  close(): Promise<void>;
}

export type LaunchBrowser = (opts: { headless: boolean }) => Promise<BrowserSession>;

/** Keep Chromium from offering to save the Amazon password: only the session cookies may stay. */
async function disablePasswordSaving(profileDir: string): Promise<void> {
  const path = join(profileDir, 'Default', 'Preferences');
  let prefs: Record<string, unknown> = {};
  try {
    const parsed: unknown = JSON.parse(await readFile(path, 'utf8'));
    if (parsed && typeof parsed === 'object') prefs = parsed as Record<string, unknown>;
  } catch { /* no profile yet, or unreadable: start from empty */ }
  const profile = (prefs.profile && typeof prefs.profile === 'object' ? prefs.profile : {}) as Record<string, unknown>;
  await writeJsonAtomic(path, { ...prefs, credentials_enable_service: false, profile: { ...profile, password_manager_enabled: false } });
}

/** Chromium with a persistent profile: the cookies stay in `profileDir`, the password never reaches Tomeru. */
export function playwrightLauncher(profileDir: string, executablePath: string): LaunchBrowser {
  return async ({ headless }) => {
    await mkdir(profileDir, { recursive: true, mode: 0o700 });
    await chmod(profileDir, 0o700);
    await disablePasswordSaving(profileDir);
    const context = await chromium.launchPersistentContext(profileDir, {
      executablePath,
      headless,
      viewport: headless ? { width: 1280, height: 900 } : null,
      args: ['--disable-features=PasswordManagerOnboarding,AutofillEnableAccountWalletStorage', '--password-store=basic'],
    });
    const page = context.pages()[0] ?? (await context.newPage());
    let closed = false;
    context.on('close', () => (closed = true));
    return {
      async goto(url) {
        const res = await page.goto(url, { waitUntil: 'domcontentloaded', timeout: 30_000 });
        return { url: page.url(), status: res?.status() ?? 0 };
      },
      async waitForUrl(match, timeoutMs) {
        const deadline = Date.now() + timeoutMs;
        while (!closed && Date.now() < deadline) {
          if (match(page.url())) return true;
          await new Promise((r) => setTimeout(r, 1000));
        }
        return false;
      },
      async close() {
        await context.close().catch(() => undefined);
      },
    };
  };
}

export function profileDirIn(stateDir: string): string {
  return join(stateDir, 'amazon-profile');
}

/**
 * Whether the saved Amazon session still works. A check that fails for another
 * reason (no network, Chromium missing) leaves the state as it was: it says
 * nothing about the login, so it must not raise a false "log in again".
 */
export class AmazonSession {
  private current: AmazonState = 'unknown';
  private checking: Promise<AmazonState> | undefined;
  private active: BrowserSession | undefined;
  private lastCheckAt = 0;
  private closed = false;

  constructor(
    private readonly launch: LaunchBrowser,
    private readonly log?: (message: string, err?: unknown) => void,
    private readonly now: () => number = Date.now,
  ) {}

  state(): AmazonState {
    return this.current;
  }

  /** Records what a reader that used the session found out. */
  report(state: Exclude<AmazonState, 'unknown'>): void {
    this.current = state;
  }

  /** Opens the notebook headless. Calls made while a check runs share its result. */
  check(): Promise<AmazonState> {
    this.checking ??= this.run().finally(() => (this.checking = undefined));
    return this.checking;
  }

  /**
   * Checks when the last check is older than `everyMs`, or when the login is
   * known to be gone (so a `login` run on the Pi is noticed within minutes).
   */
  async checkIfDue(everyMs: number, retryMs: number): Promise<void> {
    const age = this.now() - this.lastCheckAt;
    if (age >= everyMs || (this.current === 'needs_login' && age >= retryMs)) await this.check();
  }

  /** Stops checking and closes a browser that is still open. */
  async close(): Promise<void> {
    this.closed = true;
    await this.active?.close();
    await this.checking?.catch(() => undefined);
  }

  private async run(): Promise<AmazonState> {
    if (this.closed) return this.current;
    this.lastCheckAt = this.now();
    try {
      this.active = await this.launch({ headless: true });
      const { url, status } = await this.active.goto(NOTEBOOK_URL);
      if (isSignInUrl(url)) this.current = 'needs_login';
      else if (isNotebookUrl(url) && status >= 200 && status < 400) this.current = 'signed_in';
      else this.log?.('amazon session check: unexpected page');
    } catch (err) {
      this.log?.('amazon session check failed', err);
    } finally {
      const b = this.active;
      this.active = undefined;
      await b?.close();
    }
    return this.current;
  }
}

export type LoginResult = 'already' | 'signed_in' | 'timeout';

/**
 * Opens a visible Chromium on the Pi's screen and waits for the owner to sign in
 * to Amazon there. Tomeru never sees what is typed; it only sees the page URL.
 */
export async function loginInBrowser(launch: LaunchBrowser, timeoutMs = 10 * 60_000): Promise<LoginResult> {
  const browser = await launch({ headless: false });
  try {
    if (isNotebookUrl((await browser.goto(NOTEBOOK_URL)).url)) return 'already';
    return (await browser.waitForUrl(isNotebookUrl, timeoutMs)) ? 'signed_in' : 'timeout';
  } finally {
    await browser.close();
  }
}
