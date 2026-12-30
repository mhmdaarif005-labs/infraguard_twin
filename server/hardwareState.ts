// Tracks whether real hardware is currently sending data.
const LIVE_WINDOW_MS = 30_000;
let lastHardwareAt = 0;

export function markHardwareSeen(): void {
  lastHardwareAt = Date.now();
}

export function isHardwareLive(): boolean {
  return Date.now() - lastHardwareAt < LIVE_WINDOW_MS;
}
