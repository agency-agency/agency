// Device-code polling limit (RFC 8628 §3.5) as a Durable Object: one instance per device_code, so
// concurrent polls from many isolates see one strongly consistent clock. A poll sooner than the
// current interval answers `slow_down` and widens the interval by 5 s, as the RFC asks.
import { DurableObject } from 'cloudflare:workers';

export const DEVICE_POLL_INTERVAL_MS = 5_000;
export const SLOW_DOWN_STEP_MS = 5_000;

export interface PollDecision {
  allowed: boolean;
  /** The interval the client must now respect, in seconds. */
  interval: number;
}

interface PollState {
  last: number;
  intervalMs: number;
}

export class DevicePollLimiter extends DurableObject {
  /** Called once per token poll. `now` is injectable for tests. */
  async poll(now: number = Date.now()): Promise<PollDecision> {
    const st = (await this.ctx.storage.get<PollState>('s')) ?? { last: 0, intervalMs: DEVICE_POLL_INTERVAL_MS };
    if (st.last !== 0 && now - st.last < st.intervalMs) {
      st.intervalMs += SLOW_DOWN_STEP_MS;
      st.last = now;
      await this.ctx.storage.put('s', st);
      return { allowed: false, interval: st.intervalMs / 1000 };
    }
    st.last = now;
    await this.ctx.storage.put('s', st);
    // Device codes live 15 minutes; drop the state shortly after.
    await this.ctx.storage.setAlarm(now + 16 * 60_000);
    return { allowed: true, interval: st.intervalMs / 1000 };
  }

  override async alarm(): Promise<void> {
    await this.ctx.storage.deleteAll();
  }
}

/** Reads `device_code` from a token request body (form-encoded or JSON) without consuming the original. */
export async function deviceCodeOf(req: Request): Promise<string | null> {
  const text = await req.clone().text();
  const type = (req.headers.get('content-type') ?? '').toLowerCase();
  try {
    if (type.includes('application/json')) {
      const v = (JSON.parse(text) as { device_code?: unknown }).device_code;
      return typeof v === 'string' && v ? v : null;
    }
    const v = new URLSearchParams(text).get('device_code');
    return v || null;
  } catch {
    return null;
  }
}
