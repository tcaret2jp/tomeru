import { describe, expect, it } from 'vitest';
import { AmazonSession, type BrowserSession, isNotebookUrl, loginInBrowser, signInWithCredentials } from './session.js';

function fake(opts: { landing?: string; after?: string; fail?: boolean; status?: number } = {}) {
  const calls = { launched: [] as boolean[], closed: 0 };
  const launch = async ({ headless }: { headless: boolean }): Promise<BrowserSession> => {
    calls.launched.push(headless);
    if (opts.fail) throw new Error('no chromium');
    return {
      goto: async () => ({ url: opts.landing ?? 'https://read.amazon.co.jp/notebook', status: opts.status ?? 200 }),
      waitForUrl: async (match) => match(opts.after ?? ''),
      fill: async () => true,
      click: async () => true,
      submit: async () => true,
      evaluate: async () => undefined as never,
      close: async () => void calls.closed++,
    };
  };
  return { launch, calls };
}

describe('isNotebookUrl', () => {
  it('accepts only the signed-in notebook on read.amazon.co.jp', () => {
    expect(isNotebookUrl('https://read.amazon.co.jp/notebook?ref_=x')).toBe(true);
    expect(isNotebookUrl('https://www.amazon.co.jp/ap/signin?return=read.amazon.co.jp/notebook')).toBe(false);
    expect(isNotebookUrl('https://read.amazon.co.jp.evil.example/notebook')).toBe(false);
    expect(isNotebookUrl('http://read.amazon.co.jp/notebook')).toBe(false);
    expect(isNotebookUrl('https://read.amazon.co.jp/notebook/../x')).toBe(false);
    expect(isNotebookUrl('not a url')).toBe(false);
  });
});

describe('AmazonSession', () => {
  it('starts unknown, then follows the redirect', async () => {
    const ok = new AmazonSession(fake().launch);
    expect(ok.state()).toBe('unknown');
    expect(await ok.check()).toBe('signed_in');
    const out = fake({ landing: 'https://www.amazon.co.jp/ap/signin' });
    const s = new AmazonSession(out.launch);
    expect(await s.check()).toBe('needs_login');
    expect(out.calls).toEqual({ launched: [true], closed: 1 });
  });

  it('does not call an error page or a stray redirect a verdict', async () => {
    const err = new AmazonSession(fake({ status: 503 }).launch, () => undefined);
    expect(await err.check()).toBe('unknown');
    const other = new AmazonSession(fake({ landing: 'https://www.amazon.co.jp/errors/validateCaptcha' }).launch, () => undefined);
    expect(await other.check()).toBe('unknown');
  });

  it('rechecks every 10 minutes while logged out, and closes on shutdown', async () => {
    const clock = { t: 1_000_000_000 };
    const f = fake({ landing: 'https://www.amazon.co.jp/ap/signin' });
    const s = new AmazonSession(f.launch, undefined, () => clock.t);
    await s.checkIfDue(6 * 3_600_000, 600_000);
    clock.t += 300_000;
    await s.checkIfDue(6 * 3_600_000, 600_000);
    expect(f.calls.launched).toHaveLength(1);
    clock.t += 300_000;
    await s.checkIfDue(6 * 3_600_000, 600_000);
    expect(f.calls.launched).toHaveLength(2);
    await s.close();
    await s.check();
    expect(f.calls.launched).toHaveLength(2);
    await expect(s.exclusive(async () => 1)).rejects.toThrow('shutting down');
  });

  it('keeps the old state when the check itself fails', async () => {
    const logs: string[] = [];
    const s = new AmazonSession(fake({ fail: true }).launch, (m) => logs.push(m));
    s.report('signed_in');
    expect(await s.check()).toBe('signed_in');
    expect(logs).toEqual(['amazon session check failed']);
  });

  it('shares one browser between checks made at the same time', async () => {
    const f = fake();
    const s = new AmazonSession(f.launch);
    await Promise.all([s.check(), s.check()]);
    expect(f.calls.launched).toHaveLength(1);
  });
});

describe('loginInBrowser', () => {
  it('opens a visible window and closes it', async () => {
    const f = fake({ landing: 'https://www.amazon.co.jp/ap/signin', after: 'https://read.amazon.co.jp/notebook' });
    expect(await loginInBrowser(f.launch)).toBe('signed_in');
    expect(f.calls).toEqual({ launched: [false], closed: 1 });
  });
  it('says so when already signed in, and when time runs out', async () => {
    expect(await loginInBrowser(fake().launch)).toBe('already');
    expect(await loginInBrowser(fake({ landing: 'https://www.amazon.co.jp/ap/signin', after: 'x' }).launch)).toBe('timeout');
  });
});

describe('signing in again from 1Password', () => {
  const creds = { username: 'user@example.test', password: 'pw-from-op' };
  function form(opts: { reached: boolean; has?: (sel: string) => boolean }) {
    const typed: Record<string, string> = {};
    const browser: BrowserSession = {
      goto: async () => ({ url: 'https://www.amazon.co.jp/ap/signin', status: 200 }),
      waitForUrl: async () => opts.reached,
      fill: async (sel, v) => ((opts.has ?? (() => true))(sel) ? ((typed[sel] = v), true) : false),
      click: async () => true,
      submit: async () => true,
      evaluate: async () => undefined as never,
      close: async () => undefined,
    };
    return { browser, typed };
  }

  it('types the login into the form and reports success', async () => {
    const f = form({ reached: true });
    expect(await signInWithCredentials(f.browser, creds)).toBe(true);
    expect(f.typed['#ap_email_login, #ap_email']).toBe('user@example.test');
    expect(f.typed['#ap_password']).toBe('pw-from-op');
  });

  it('gives up when the form is not there', async () => {
    const f = form({ reached: false, has: () => false });
    expect(await signInWithCredentials(f.browser, creds)).toBe(false);
  });

  it('turns needs_login into signed_in, and tries only once every 10 minutes', async () => {
    const clock = { t: 1_000_000_000 };
    const logs: string[] = [];
    let reads = 0;
    const launch = async (): Promise<BrowserSession> => {
      let signedIn = false;
      return {
        ...form({ reached: true }).browser,
        fill: async () => ((signedIn = true), true),
        goto: async () => ({ url: signedIn ? 'https://read.amazon.co.jp/notebook' : 'https://www.amazon.co.jp/ap/signin', status: 200 }),
      };
    };
    const s = new AmazonSession(launch, (m) => logs.push(m), () => clock.t, async () => (reads++, creds));
    expect(await s.check()).toBe('signed_in');
    s.report('needs_login');
    clock.t += 300_000;
    expect(await s.check()).toBe('needs_login');
    expect(reads).toBe(1);
    clock.t += 600_000;
    expect(await s.check()).toBe('signed_in');
    expect(logs.join(' ')).not.toContain('pw-from-op');
  });

  it('does not submit an empty code when the item has no one-time password', async () => {
    const f = form({ reached: false });
    f.browser.evaluate = (async () => true) as BrowserSession['evaluate'];
    expect(await signInWithCredentials(f.browser, creds)).toBe(false);
    expect(f.typed['#auth-mfa-otpcode']).toBeUndefined();
  });

  it('stays needs_login when 1Password cannot be read', async () => {
    const launch = async (): Promise<BrowserSession> => form({ reached: true }).browser;
    const s = new AmazonSession(launch, () => undefined, Date.now, async () => { throw new Error('op failed'); });
    expect(await s.check()).toBe('needs_login');
  });
});
