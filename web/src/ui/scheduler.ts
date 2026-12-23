// Latest-wins job runner for live previews: at most one render in flight, and while it
// runs only the newest request is kept. Typing fast never builds a queue.

export class LatestOnly {
  private running = false;
  private next: (() => Promise<void>) | null = null;
  private timer: ReturnType<typeof setTimeout> | undefined;

  constructor(private readonly onBusy: (busy: boolean) => void) {}

  request(job: () => Promise<void>, delayMs = 60): void {
    this.next = job;
    clearTimeout(this.timer);
    this.timer = setTimeout(() => void this.pump(), delayMs);
  }

  cancel(): void {
    clearTimeout(this.timer);
    this.next = null;
  }

  private async pump(): Promise<void> {
    if (this.running || !this.next) return;
    const job = this.next;
    this.next = null;
    this.running = true;
    this.onBusy(true);
    try {
      await job();
    } finally {
      this.running = false;
      if (this.next) void this.pump();
      else this.onBusy(false);
    }
  }
}
