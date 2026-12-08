export interface WebSerialCallbacks {
  onLine: (rawLine: string) => void;
  onPacketParsed: (packetLine: string) => void;
  onDisconnect: () => void;
  onError: (msg: string) => void;
}

export class WebSerialEsp32Adapter {
  private port: any = null;
  private reader: ReadableStreamDefaultReader<string> | null = null;
  private keepReading = false;
  private accumulator: Record<string, number | string> = {};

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
            this.processLine(line, callbacks);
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

  private processLine(line: string, callbacks: WebSerialCallbacks) {
    // Handles compact single-line format: TEMP:27.9,HUM:77.6,RAIN:1023,AX:0.00,AY:0.00,AZ:0.00
    if (line.includes('TEMP:') && line.includes('RAIN:')) {
      callbacks.onPacketParsed(line);
      return;
    }

    // Also supports multiline ESP32 output matching user's serial screenshots:
    // TEMP: 27.90 / HUMIDITY: 77.60 / RAIN: 1023.00 / ALARM: NORMAL
    const match = line.match(/^(TEMP|TEMPERATURE|HUM|HUMIDITY|RAIN|AX|AY|AZ|ALARM)\s*:\s*([^\s,]+)/i);
    if (match) {
      const key = match[1].toUpperCase();
      const val = match[2];
      const normKey = key === 'TEMPERATURE' ? 'TEMP' : key === 'HUMIDITY' ? 'HUM' : key;
      this.accumulator[normKey] = normKey === 'ALARM' ? val : Number(val);

      if (
        this.accumulator.TEMP !== undefined &&
        this.accumulator.HUM !== undefined &&
        this.accumulator.RAIN !== undefined
      ) {
        const packet = `TEMP:${this.accumulator.TEMP},HUM:${this.accumulator.HUM},RAIN:${this.accumulator.RAIN},AX:${
          this.accumulator.AX ?? 0
        },AY:${this.accumulator.AY ?? 0},AZ:${this.accumulator.AZ ?? 0}`;
        this.accumulator = {};
        callbacks.onPacketParsed(packet);
      }
    }
  }

  async disconnect(): Promise<void> {
    this.keepReading = false;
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
