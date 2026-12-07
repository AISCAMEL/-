// 診断用：直近のイベント（着信・WS処理）をメモリに保持する共有リングバッファ。
// 通話が繋がらない不具合の切り分け用。debug/scheduling で参照する。
const events: { t: string; msg: string }[] = [];

export function logEvent(msg: string): void {
  events.push({ t: new Date().toISOString(), msg });
  while (events.length > 60) events.shift();
}

export function getEvents(): { t: string; msg: string }[] {
  return events.slice(-60);
}
