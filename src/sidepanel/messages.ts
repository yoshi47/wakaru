import { MODEL } from '../mt/plamo/modelStore';

/** The model size as the UI shows it, from the pinned file rather than written in two places. */
export const MODEL_MB = Math.round(MODEL.bytes / 1_000_000);

/** The first run: PLaMo's setup is the main action, Chrome is the way past it. */
export const FIRST_RUN_LABEL = 'PLaMo の準備';

/** Everything needed is not here yet, but the model is: 開始 installs the rest and starts. */
export const FIRST_MESSAGE = '「開始」を押すと、足りない言語パックや翻訳モデルをダウンロードしてから聞き取ります';

/**
 * The line when the tab on screen is not the captured one. `hearing` is while a session runs:
 * another target cannot be taken then, so it says to stop before clicking the icon again.
 * It leads with the audio source rather than "対象外": that read as "translation is unavailable
 * in this tab", which is not what the notice means.
 */
export function offTargetNotice(name: string, hearing: boolean): string {
  return hearing
    ? `音声を聞き取っているのは${name}です。いま見ているタブの音声は入っていませんが、字幕と翻訳はそのまま続きます。聞き取るタブを変えるには、停止してから会議のタブでアイコンを押してください`
    : `音声を聞き取るのは${name}です。いま見ているタブの音声は入りません。会議のタブでアイコンを押すと、聞き取るタブを変えられます`;
}
