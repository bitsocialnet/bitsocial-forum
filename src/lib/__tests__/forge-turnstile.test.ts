import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

type RenderOptions = {
  sitekey: string;
  appearance: string;
  retry: string;
  'response-field': boolean;
  callback: (token: string) => void;
  'error-callback': (code: string) => boolean;
  'expired-callback': () => void;
  'timeout-callback': () => void;
  'unsupported-callback': () => void;
  'before-interactive-callback': () => void;
};

const turnstileWindow = window as Window & { turnstile?: unknown };
const getContainer = () => document.querySelector<HTMLElement>('[data-turnstile-container]');
const getScript = () => document.head.querySelector<HTMLScriptElement>('script[src*="challenges.cloudflare.com"]');

function installTurnstile() {
  const options: RenderOptions[] = [];
  const api = {
    render: vi.fn((_container: HTMLElement, renderOptions: RenderOptions): string | null | undefined => {
      options.push(renderOptions);
      return `widget-${options.length}`;
    }),
    remove: vi.fn(),
  };
  turnstileWindow.turnstile = api;
  const getOptions = (index = 0) => {
    const result = options[index];
    if (!result) throw new Error('Turnstile widget was not rendered');
    return result;
  };
  return { api, getOptions };
}

let getTurnstileToken: typeof import('../forge-turnstile').getTurnstileToken;

describe('Forge Turnstile token', () => {
  beforeEach(async () => {
    vi.resetModules();
    delete turnstileWindow.turnstile;
    getScript()?.remove();
    ({ getTurnstileToken } = await import('../forge-turnstile'));
  });

  afterEach(() => {
    vi.useRealTimers();
    document.querySelectorAll('[data-turnstile-container]').forEach((container) => container.remove());
    getScript()?.remove();
    delete turnstileWindow.turnstile;
  });

  it('does not load the external script or create a widget on import', () => {
    expect(getScript()).toBeNull();
    expect(getContainer()).toBeNull();
  });

  it('keeps an interactive signup challenge inside the open account dialog', async () => {
    const { getOptions } = installTurnstile();
    const dialog = document.createElement('dialog');
    dialog.setAttribute('data-forge-account-dialog', '');
    dialog.open = true;
    document.body.appendChild(dialog);
    try {
      const pending = getTurnstileToken('signup-site-key');
      await Promise.resolve();
      expect(getContainer()?.parentElement).toBe(dialog);
      getOptions().callback('verified');
      await expect(pending).resolves.toBe('verified');
      expect(getContainer()).toBeNull();
    } finally {
      dialog.remove();
    }
  });

  it('cancels an interactive challenge, clears its deadline and ignores a late token', async () => {
    vi.useFakeTimers();
    const { api, getOptions } = installTurnstile();
    const controller = new AbortController();
    const pending = getTurnstileToken('site-key', controller.signal);
    await Promise.resolve();
    getOptions()['before-interactive-callback']();
    controller.abort();
    getOptions().callback('late-token');
    await expect(pending).rejects.toMatchObject({ name: 'AbortError' });
    expect(api.remove).toHaveBeenCalledExactlyOnceWith('widget-1');
    expect(getContainer()).toBeNull();
    expect(vi.getTimerCount()).toBe(0);
  });

  it('cancels before the script loads and leaves the shared script available to the next attempt', async () => {
    const controller = new AbortController();
    const pending = getTurnstileToken('site-key', controller.signal);
    const script = getScript();
    expect(script).not.toBeNull();
    controller.abort();
    await expect(pending).rejects.toMatchObject({ name: 'AbortError' });

    const next = getTurnstileToken('site-key');
    expect(getScript()).toBe(script);
    const { api, getOptions } = installTurnstile();
    script!.dispatchEvent(new Event('load'));
    await Promise.resolve();
    await Promise.resolve();
    getOptions().callback('next-token');
    await expect(next).resolves.toBe('next-token');
    expect(api.render).toHaveBeenCalledOnce();
    expect(getOptions().sitekey).toBe('site-key');
  });

  it('shares one lazy script load while giving concurrent callers fresh widgets and tokens', async () => {
    const first = getTurnstileToken('first-site-key');
    const second = getTurnstileToken('second-site-key');
    expect(document.head.querySelectorAll('script[src*="challenges.cloudflare.com"]')).toHaveLength(1);
    expect(getScript()?.src).toBe('https://challenges.cloudflare.com/turnstile/v0/api.js?render=explicit');
    expect(getScript()?.async).toBe(true);

    const { api, getOptions } = installTurnstile();
    getScript()?.dispatchEvent(new Event('load'));
    await Promise.resolve();
    await Promise.resolve();
    expect(api.render).toHaveBeenCalledTimes(2);
    expect(getOptions().sitekey).toBe('first-site-key');
    expect(getOptions(1).sitekey).toBe('second-site-key');

    getOptions().callback('first-token');
    getOptions(1).callback('second-token');
    await expect(first).resolves.toBe('first-token');
    await expect(second).resolves.toBe('second-token');
    expect(api.remove).toHaveBeenCalledTimes(2);
    expect(getContainer()).toBeNull();
  });

  it.each([
    ['error', 'Turnstile script failed to load'],
    ['load', 'Turnstile script loaded without its API'],
  ])('removes an unusable script after %s and permits another attempt', async (event, message) => {
    const failed = getTurnstileToken('site-key');
    getScript()?.dispatchEvent(new Event(event));
    await expect(failed).rejects.toMatchObject({ message, code: 'antispam_failed' });
    expect(getScript()).toBeNull();

    const retry = getTurnstileToken('site-key');
    expect(getScript()).not.toBeNull();
    const { getOptions } = installTurnstile();
    getScript()?.dispatchEvent(new Event('load'));
    await Promise.resolve();
    await Promise.resolve();
    getOptions().callback('retry-token');
    await expect(retry).resolves.toBe('retry-token');
  });

  it('times out a script load and allows the next call to load it again', async () => {
    vi.useFakeTimers();
    const failed = getTurnstileToken('site-key').catch((error: unknown) => error);
    await vi.advanceTimersByTimeAsync(15_000);
    expect(await failed).toMatchObject({ message: 'Turnstile script load timed out', code: 'antispam_failed' });
    expect(getScript()).toBeNull();

    const retry = getTurnstileToken('site-key');
    expect(getScript()).not.toBeNull();
    const { getOptions } = installTurnstile();
    getScript()?.dispatchEvent(new Event('load'));
    await Promise.resolve();
    await Promise.resolve();
    getOptions().callback('retry-token');
    await expect(retry).resolves.toBe('retry-token');
  });

  it('keeps interactive challenges visible in a themed panel and cleans up after success', async () => {
    vi.useFakeTimers();
    const { api, getOptions } = installTurnstile();
    const pending = getTurnstileToken('site-key');
    await Promise.resolve();
    expect(getOptions()).toMatchObject({
      sitekey: 'site-key',
      action: 'signup',
      appearance: 'interaction-only',
      retry: 'never',
      'refresh-expired': 'never',
      'response-field': false,
    });
    expect(getContainer()?.className).toBe('');

    getOptions()['before-interactive-callback']();
    const container = getContainer();
    expect(container?.classList.contains('glass-panel')).toBe(true);
    expect(container?.style.position).toBe('fixed');
    expect(container?.style.backgroundColor).toBe('hsl(var(--background))');
    expect(container?.style.display).not.toBe('none');
    expect(container?.style.visibility).not.toBe('hidden');

    getOptions().callback('token');
    getOptions()['error-callback']('late-error');
    getOptions()['before-interactive-callback']();
    expect(vi.getTimerCount()).toBe(0);
    await expect(pending).resolves.toBe('token');
    expect(api.remove).toHaveBeenCalledExactlyOnceWith('widget-1');
    expect(getContainer()).toBeNull();
  });

  it.each([
    ['error-callback', 'Turnstile error 300030'],
    ['expired-callback', 'Turnstile token expired'],
    ['timeout-callback', 'Turnstile challenge timed out'],
    ['unsupported-callback', 'Turnstile is not supported by this browser'],
    ['callback', 'Turnstile returned an empty token'],
  ] as const)('rejects and cleans up on %s, allowing a fresh attempt', async (callback, message) => {
    const { api, getOptions } = installTurnstile();
    const pending = getTurnstileToken('site-key');
    await Promise.resolve();
    if (callback === 'error-callback') expect(getOptions()[callback]('300030')).toBe(true);
    else if (callback === 'callback') getOptions()[callback]('');
    else getOptions()[callback]();
    await expect(pending).rejects.toThrow(message);
    expect(api.remove).toHaveBeenCalledWith('widget-1');
    expect(getContainer()).toBeNull();

    const retry = getTurnstileToken('site-key');
    await Promise.resolve();
    getOptions(1).callback('retry-token');
    await expect(retry).resolves.toBe('retry-token');
  });

  it('removes a silent widget after the token deadline', async () => {
    vi.useFakeTimers();
    const { api } = installTurnstile();
    const pending = getTurnstileToken('site-key').catch((error: unknown) => error);
    await vi.advanceTimersByTimeAsync(30_000);
    expect(await pending).toMatchObject({ message: 'Turnstile check timed out', code: 'antispam_failed' });
    expect(api.remove).toHaveBeenCalledWith('widget-1');
    expect(getContainer()).toBeNull();
  });

  it('extends the deadline when interaction starts so the user has time to solve', async () => {
    vi.useFakeTimers();
    const { api, getOptions } = installTurnstile();
    const pending = getTurnstileToken('site-key').catch((error: unknown) => error);
    await vi.advanceTimersByTimeAsync(29_000);
    getOptions()['before-interactive-callback']();
    await vi.advanceTimersByTimeAsync(119_999);
    expect(getContainer()).not.toBeNull();
    expect(api.remove).not.toHaveBeenCalled();
    await vi.advanceTimersByTimeAsync(1);
    expect(await pending).toMatchObject({ message: 'Turnstile check timed out', code: 'antispam_failed' });
    expect(getContainer()).toBeNull();
  });

  it('removes a widget whose callback fires synchronously during render', async () => {
    const { api } = installTurnstile();
    api.render.mockImplementationOnce((_container, options) => {
      options.callback('synchronous-token');
      return 'synchronous-widget';
    });
    await expect(getTurnstileToken('site-key')).resolves.toBe('synchronous-token');
    expect(api.remove).toHaveBeenCalledExactlyOnceWith('synchronous-widget');
    expect(getContainer()).toBeNull();
  });

  it.each([null, undefined])('rejects when rendering returns %s instead of a widget', async (widgetId) => {
    const { api } = installTurnstile();
    api.render.mockReturnValueOnce(widgetId);
    await expect(getTurnstileToken('site-key')).rejects.toThrow('Turnstile widget failed to render');
    expect(getContainer()).toBeNull();
  });

  it('cleans up after rendering throws', async () => {
    const { api } = installTurnstile();
    api.render.mockImplementationOnce(() => {
      throw new Error('render failed');
    });
    await expect(getTurnstileToken('site-key')).rejects.toThrow('render failed');
    expect(getContainer()).toBeNull();
  });

  it('still removes the container if Turnstile removal throws', async () => {
    const { api, getOptions } = installTurnstile();
    api.remove.mockImplementationOnce(() => {
      throw new Error('already removed');
    });
    const pending = getTurnstileToken('site-key');
    await Promise.resolve();
    getOptions().callback('token');
    await expect(pending).resolves.toBe('token');
    expect(getContainer()).toBeNull();
  });
});
