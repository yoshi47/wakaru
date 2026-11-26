import { describe, expect, it } from 'vitest';
import { DEFAULT_GLOSSARY, phraseHints } from '../src/asr/glossary';

describe('phraseHints', () => {
  it('trims, drops empty lines, and removes duplicates', () => {
    expect(phraseHints([' alpha ', '', 'beta', 'alpha', '  '])).toEqual([
      { phrase: 'alpha', boost: 3 },
      { phrase: 'beta', boost: 3 },
    ]);
  });

  it('takes a boost', () => {
    expect(phraseHints(['alpha'], 3)).toEqual([{ phrase: 'alpha', boost: 3 }]);
  });
});

describe('DEFAULT_GLOSSARY', () => {
  it('is empty by default; users add their own terms in settings', () => {
    expect(DEFAULT_GLOSSARY).toEqual([]);
  });
});
