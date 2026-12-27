import { recordReportError, reportLog } from '../bug-report-log';
import { EventEmitter } from 'node:events';
import { describe, expect, it, vi } from 'vitest';
import { getDetails, makeReport, inbox } from '../bug-report';
import { parseCheck, publishReport, type ReportClient } from '../bug-report-publish';
import { canonicalScreenshot } from '../bug-report-images';
vi.mock('../report-client', () => ({ pageKind: () => 'Home' }));
describe('public report', () => {
  it('only publishes the displayed diagnostics, message and canonical screenshot URL', () => {
    vi.stubGlobal('navigator', { userAgent: 'Test agent', onLine: true });
    vi.stubGlobal('innerWidth', 900);
    try {
      const details = getDetails();
      const url = 'https://forgeimg.net/' + 'a'.repeat(64);
      const photo = canonicalScreenshot(url + '/personal.png?secret=true')!;
      expect(photo).toEqual(url + '.png');
      expect(canonicalScreenshot(url.replace('.net/', '.net.invalid/') + '.jpg')).toBeUndefined();
      const report = makeReport('Image missing\nAfter refresh', details, [photo])!;
      expect(report.title).toBe('[bitsocial-forum] Image missing After refresh');
      expect(report.content).toContain(photo);
      for (const [k, v] of Object.entries(details)) expect(report.content).toContain(k + ': ' + v);
      expect(report.content).not.toMatch(/personal|secret|Test agent/);
      expect(makeReport('password=private', details)).toBeUndefined();
      expect(makeReport('Key import failed: ' + 'A'.repeat(43), details)).toBeUndefined();
      expect(makeReport('A'.repeat(43) + '=', details)).toBeUndefined();
    } finally {
      vi.unstubAllGlobals();
    }
  });
  it('only keeps the last six error categories, never an exception message, stack, arbitrary name or unknown code', () => {
    recordReportError('app', new RangeError('old'));
    recordReportError('promise', new TypeError('secret'));
    for (let i = 0; i < 8; i++) recordReportError('app', new Error('secret'));
    recordReportError('runtime', new SyntaxError('secret'));
    recordReportError('promise', new RangeError('secret'));
    recordReportError('app', { code: 'ERR_FAILED_TO_FETCH_COMMUNITY_FROM_GATEWAYS', message: 'secret' });
    recordReportError('runtime', Object.assign(new Error('secret'), { name: 'secret', code: 'secret' }));
    expect(reportLog()).toBe('promise/TypeError, app/Error, runtime/SyntaxError, promise/RangeError, app/ERR_FAILED_TO_FETCH_COMMUNITY_FROM_GATEWAYS, runtime/Error');
  });
});
describe('community publication', () => {
  const report = { title: '[bitsocial-forum] Loading failed', content: '## What happened\nLoading failed' };
  const setup = () => {
    const post = Object.assign(new EventEmitter(), {
      state: 'publishing',
      cid: 'receipt',
      publish: vi.fn(async () => {}),
      stop: vi.fn(async () => {}),
      publishChallengeAnswers: vi.fn(async () => {}),
    });
    const createComment = vi.fn(async () => post);
    const pkc = { createSigner: async () => ({ address: 'fresh' }), createComment } as unknown as ReportClient;
    return { pkc, post, createComment };
  };
  it('uses a fresh signer, respects sparse challenge indices, and waits for verification', async () => {
    const { pkc, post, createComment } = setup();
    post.publish.mockImplementation(async () => {
      post.emit('error', new Error('discarded message'));
      post.emit('challenge', { challenges: { 1: { type: 'text/plain', challenge: 'Question' } } });
    });
    post.publishChallengeAnswers.mockImplementation(async () => {
      post.emit('challengeverification', { challengeSuccess: true });
    });
    const result = await publishReport(pkc, report, new AbortController().signal, (_, answer) => {
      answer('2');
      answer('again');
    });
    expect(createComment).toHaveBeenCalledWith({ ...report, communityPublicKey: inbox, signer: { address: 'fresh' } });
    expect(post.publishChallengeAnswers).toHaveBeenCalledOnce();
    expect(post.publishChallengeAnswers).toHaveBeenCalledWith({ challengeAnswers: { 1: '2' } });
    expect(result).toEqual({ status: 'accepted', cid: 'receipt' });
    expect(post.stop).toHaveBeenCalledOnce();
  });
  it('stops waiting for a receipt even if the arriving challenge is unsupported', async () => {
    const { pkc, post } = setup();
    const waiting = vi.fn();
    const result = publishReport(pkc, report, new AbortController().signal, vi.fn(), waiting);
    await vi.waitFor(() => expect(waiting).toHaveBeenLastCalledWith(true));
    post.emit('challenge', { challenges: { 0: { type: 'unsupported', challenge: 'Question' } } });
    await expect(result).rejects.toThrow();
    expect(waiting).toHaveBeenLastCalledWith(false);
    expect(post.publishChallengeAnswers).not.toHaveBeenCalled();
  });
  it('does not send a late answer after closing', async () => {
    const { pkc, post } = setup();
    const controller = new AbortController();
    post.publish.mockImplementation(async () => {
      post.emit('challenge', { challenges: { 0: { type: 'text/plain', challenge: 'Question' } } });
    });
    await expect(
      publishReport(pkc, report, controller.signal, (_, answer) => {
        controller.abort();
        answer('late');
      }),
    ).rejects.toThrow();
    expect(post.publishChallengeAnswers).not.toHaveBeenCalled();
    expect(post.stop).toHaveBeenCalledOnce();
  });
  it('restricts hosted checks to the configured SpamBlocker origin and session format', () => {
    vi.stubGlobal('location', { origin: 'https://example.org' });
    const url = 'https://spamblocker.bitsocial.net/api/v1/iframe/12345678-1111-4abc-9999-0123456789ab/lazy#payload=YWJj';
    expect(parseCheck('url/iframe', url)?.kind).toBe('spam');
    expect(parseCheck('url/iframe', url.replace('.net/', '.net.example/'))).toBeUndefined();
    expect(parseCheck('url/iframe', url.replace('/lazy', '/other'))).toBeUndefined();
    vi.unstubAllGlobals();
  });
});
