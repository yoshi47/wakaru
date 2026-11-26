export const DEFAULT_GLOSSARY: readonly string[] = [];

export type PhraseHint = { phrase: string; boost: number };

/**
 * The arguments for SpeechRecognitionPhrase: trimmed, non-empty, unique. A fixed boost of 3
 * (about 20x), not 4 or more: a very high one makes the recognizer hear the phrase in other words.
 */
export function phraseHints(terms: readonly string[], boost = 3): PhraseHint[] {
  const seen = new Set<string>();
  const out: PhraseHint[] = [];
  for (const raw of terms) {
    const phrase = raw.trim();
    if (!phrase || seen.has(phrase)) continue;
    seen.add(phrase);
    out.push({ phrase, boost });
  }
  return out;
}
