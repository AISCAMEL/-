// DB・Googleカレンダーを使わない、メモリ上の予約ツール（シミュレーション用）。
// find_available_slots / book_appointment / find_appointment / cancel_appointment / end_call を模擬する。

import type { ToolRunner } from '../ai/llm.js';
import type { CallSignals } from '../ai/schedulingTools.js';
import { formatDateTimeLabel } from '../ai/dialog/datetime.js';

export interface FakeBooking { date: string; time: string; type: string; customer_name: string | null; phone: string | null; }

export class FakeCalendar {
  readonly bookings: FakeBooking[] = [];
  /** 'YYYY-MM-DD HH:MM' の埋まっている枠。 */
  constructor(private readonly busy: string[] = [], private readonly times: string[] = ['10:00', '15:00', '16:00']) {}

  runner(signals: CallSignals): ToolRunner {
    return async (name, input) => {
      if (name === 'end_call') { signals.endCall = true; return { ended: true }; }
      if (name === 'find_available_slots') {
        const date = String(input?.date ?? '');
        const slots = this.times
          .filter((t) => !this.busy.includes(`${date} ${t}`) && !this.bookings.some((b) => b.date === date && b.time === t))
          .map((t) => ({ date, time: t, label: formatDateTimeLabel(date, t) }));
        return slots.length ? { slots } : { slots: [], message: '空きがありません' };
      }
      if (name === 'book_appointment') {
        const date = String(input?.date ?? ''); const time = String(input?.time ?? '');
        if (this.busy.includes(`${date} ${time}`)) return { booked: false, reason: 'conflict', message: '満席です' };
        this.bookings.push({
          date, time, type: String(input?.type ?? '予約'),
          customer_name: (input?.customer_name as string) ?? null, phone: (input?.phone as string) ?? null,
        });
        return { booked: true, when: formatDateTimeLabel(date, time), note: '仮予約として登録しました。' };
      }
      if (name === 'find_appointment') return { found: false, message: '該当なし' };
      if (name === 'cancel_appointment') return { cancelled: true };
      return { error: `unknown tool: ${name}` };
    };
  }
}
