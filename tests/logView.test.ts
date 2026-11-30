import { describe, expect, it } from 'vitest';
import { LogView } from '../src/sidepanel/ui';

const textarea = () => ({ value: '', scrollTop: 0, scrollHeight: 0 }) as HTMLTextAreaElement;
const body = (text: string) =>
  text
    .trimEnd()
    .split('\n')
    .map((line) => line.replace(/^\S+ \+\d+ms /, ''));

describe('LogView', () => {
  it('shows the speech on screen', () => {
    const el = textarea();
    const view = new LogView(el);
    view.log('ja final "来週のリリースについて"');
    expect(body(el.value)).toEqual(['ja final "来週のリリースについて"']);
  });

  it('copies the speech as is, or hidden for a public report', () => {
    const view = new LogView(textarea());
    view.log('ja final "来週のリリースについて"');
    view.log('arbiter pick ja conf=0.91');
    expect(body(view.logText(false))).toEqual(['ja final "来週のリリースについて"', 'arbiter pick ja conf=0.91']);
    expect(body(view.logText(true))).toEqual(['ja final "…"', 'arbiter pick ja conf=0.91']);
  });

  it('hides speech that held a quote of its own', () => {
    const view = new LogView(textarea());
    view.log('en final "he said "ship it" today"');
    expect(body(view.logText(true))).toEqual(['en final "…"']);
  });

  it('hides every quoted span of a line, with what lies between them', () => {
    const view = new LogView(textarea());
    view.log('decide ja "来週" rejected en:"next week" conf=0.4');
    expect(body(view.logText(true))).toEqual(['decide ja "…" conf=0.4']);
  });

  it('hides speech that ran over a newline', () => {
    const view = new LogView(textarea());
    view.log('ja final "一行目\n二行目"');
    expect(view.logText(true)).not.toContain('二行目');
  });

  it('clears both the screen and the copy', () => {
    const el = textarea();
    const view = new LogView(el);
    view.log('ja final "来週のリリースについて"');
    view.clearLog();
    expect(el.value).toBe('');
    expect(view.logText(false)).toBe('\n');
  });

  it('leaves the screen showing the speech after a redacted copy', () => {
    const el = textarea();
    const view = new LogView(el);
    view.log('ja final "来週のリリースについて"');
    view.logText(true);
    expect(body(el.value)).toEqual(['ja final "来週のリリースについて"']);
  });
});
