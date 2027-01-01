// One budget for the directory, ordinary calendars and guest calendars.
const spacing = 2_100;
const sourceBudget = 420_000;
const minimumHold = 30 * 60 * 1000;
export const jphlOrganization = "JMl7VkKm9tAADBaxxdiI";

export function jphlResumeTime(retryAfter: string | null, now: number): number {
  const header = retryAfter?.trim() ?? "";
  const requested = /^\d+$/.test(header) ? now + Number(header) * 1000 : Date.parse(header);
  if (Number.isNaN(requested)) return now + minimumHold;
  return Math.min(Number.MAX_SAFE_INTEGER, Math.max(now + minimumHold, requested));
}

export function jphlBusy(state: Record<string, unknown>, now: number): boolean {
  return ["rampLeaseUntilMs", "rampResumeAtMs"].some((key) => {
    const value = state[key];
    return value !== undefined && (!Number.isSafeInteger(value) || Number(value) > now);
  });
}

export class RampPause extends Error {
  constructor(message: string, readonly resumeAtMs?: number) {
    super(message);
  }
}

// Callers run serially. A pause is propagated out of the ordinary feed error
// handlers so no partially collected schedule can be mistaken for a full run.
export class JphlPace {
  private next = 0;
  private readonly end: number;

  constructor(
    private readonly now = Date.now,
    private readonly wait: (ms: number) => Promise<void> =
      (ms) => new Promise((resolve) => setTimeout(resolve, ms)),
  ) {
    this.end = now() + sourceBudget;
  }

  async begin(): Promise<void> {
    const remaining = this.next - this.now();
    if (remaining > 0) await this.wait(remaining);
    this.checkTime();
    this.next = this.now() + spacing;
  }

  checkTime(): void {
    if (this.now() >= this.end) {
      throw new RampPause("JPHL refresh reached its collection deadline. The last schedule was preserved.");
    }
  }

  check(response: Response): void {
    const retry = response.headers.get("retry-after");
    if (response.status === 429 || response.status === 403 || (!response.ok && retry != null)) {
      throw new RampPause(
        `JPHL provider requested a pause (HTTP ${response.status}). The last schedule was preserved.`,
        jphlResumeTime(retry, this.now()),
      );
    }
    this.checkTime();
  }
}
