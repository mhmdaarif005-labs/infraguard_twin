export interface WebSerialCallbacks {
  onLine: (rawLine: string) => void;
  onPacketParsed: (packetLine: string) => void;
  onDisconnect: () => void;
  onError: (msg: string) => void;
}

export type Esp32FrameSink = (packet: string) => void;

const AX_KEYS = new Set(['AX', 'AY', 'AZ']);

function finiteNumber(value: string | number): number {
  const parsed = typeof value === 'number' ? value : Number(value);
  return Number.isFinite(parsed) ? parsed : 0;
}

/**
 * Buffers ESP32 sensor lines and emits one compact packet per cycle.
 * Flushes on AZ, ALARM, a new TEMP cycle, or after the debounce window.
 */
export class Esp32FrameAssembler {
  private accumulator: Record<string, number | string> = {};
  private timer: ReturnType<typeof setTimeout> | null = null;

  constructor(
    private readonly onPacket: Esp32FrameSink,
    private readonly debounceMs = 25
  ) {}

  reset(): void {
    this.accumulator = {};
    this.clearTimer();
  }

  private clearTimer(): void {
    if (this.timer) {
      clearTimeout(this.timer);
      this.timer = null;
    }
  }

  private flush(): void {
    this.clearTimer();
    const core = this.accumulator;
    if (core.TEMP === undefined) {
      this.accumulator = {};
      return;
    }
    const packet = `TEMP:${core.TEMP},HUM:${core.HUM ?? 0},RAIN:${core.RAIN ?? 0},AX:${finiteNumber(core.AX ?? 0)},AY:${finiteNumber(core.AY ?? 0)},AZ:${finiteNumber(core.AZ ?? 0)}`;
    this.accumulator = {};
    this.onPacket(packet);
  }

  private scheduleDebounce(): void {
    if (this.timer) clearTimeout(this.timer);
    this.timer = setTimeout(() => this.flush(), this.debounceMs);
  }

  processLine(line: string): void {
    const trimmed = line.trim();
    if (!trimmed) return;

    // Compact single-line frames are passed through unchanged.
    if (trimmed.includes('TEMP:') && trimmed.includes('RAIN:')) {
      this.clearTimer();
      this.accumulator = {};
      this.onPacket(trimmed);
      return;
    }

    const match = trimmed.match(
      /^(TEMP|TEMPERATURE|HUM|HUMIDITY|RAIN|AX|AY|AZ|ALARM)\s*:\s*([^\s,]+)/i
    );
    if (!match) return;

    const key = match[1].toUpperCase();
    const value = match[2];
    const normKey = key === 'TEMPERATURE' ? 'TEMP' : key === 'HUMIDITY' ? 'HUM' : key;

    if (normKey === 'ALARM') {
      this.flush();
      return;
    }

    if (normKey === 'TEMP' && this.accumulator.TEMP !== undefined) {
      this.flush();
    }

    this.accumulator[normKey] = AX_KEYS.has(normKey) ? finiteNumber(value) : value;

    const hasCore =
      this.accumulator.TEMP !== undefined &&
      this.accumulator.HUM !== undefined &&
      this.accumulator.RAIN !== undefined;

    if (hasCore && normKey === 'AZ') {
      this.flush();
    } else if (hasCore) {
      this.scheduleDebounce();
    }
  }
}

export class WebSerialEsp32Adapter {
  private port: any = null;
  private reader: ReadableStreamDefaultReader<string> | null = null;
  private keepReading = false;
  private assembler: Esp32FrameAssembler | null = null;

  isSupported(): boolean {
    return typeof navigator !== 'undefined' && 'serial' in navigator;
  }

  async connect(baudRate = 115200, callbacks: WebSerialCallbacks): Promise<void> {
    if (!this.isSupported()) {
      throw new Error('Web Serial API is not supported in this browser. Use Chromium/Edge or Node-RED HTTP sync.');
    }

    const navSerial = (navigator as any).serial;
    this.port = await navSerial.requestPort();
    await this.port.open({ baudRate });
    this.keepReading = true;
    this.assembler = new Esp32FrameAssembler((packet) => callbacks.onPacketParsed(packet), 25);

    const decoder = new TextDecoderStream();
    this.port.readable.pipeTo(decoder.writable).catch(() => {});
    this.reader = decoder.readable.getReader();

    let buffer = '';
    const readLoop = async () => {
      try {
        while (this.keepReading && this.reader) {
          const { value, done } = await this.reader.read();
          if (done) break;
          if (!value) continue;
          buffer += value;
          const lines = buffer.split(/\r?\n/);
          buffer = lines.pop() ?? '';
          for (const raw of lines) {
            const line = raw.trim();
            if (!line) continue;
            callbacks.onLine(line);
            this.assembler?.processLine(line);
          }
        }
      } catch (err: any) {
        if (this.keepReading) {
          callbacks.onError(err?.message || 'ESP32 serial stream interrupted');
        }
      } finally {
        callbacks.onDisconnect();
      }
    };

    void readLoop();
  }

  async disconnect(): Promise<void> {
    this.keepReading = false;
    this.assembler?.reset();
    this.assembler = null;
    try {
      await this.reader?.cancel();
    } catch {
      // ignore
    }
    this.reader = null;
    try {
      await this.port?.close();
    } catch {
      // ignore
    }
    this.port = null;
  }
}

export const webSerialAdapter = new WebSerialEsp32Adapter();