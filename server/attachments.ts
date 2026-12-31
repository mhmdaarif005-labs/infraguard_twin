// Email attachments for critical alarm notifications.
//
// Scope (deliberate): attachments are attached only to critical alarm emails.
// Digests and the email sign-in OTP never carry attachments.
// Format: JSON incident record (no extra dependencies).

export interface MailAttachment {
  filename: string;
  contentType: string;
  content: string; // UTF-8 text
}

export const MAX_ATTACHMENT_BYTES = 256 * 1024;
export const MAX_TOTAL_ATTACHMENT_BYTES = 1024 * 1024;
export const ALLOWED_ATTACHMENT_TYPES = new Set(['application/json', 'text/csv', 'text/plain']);

// ASCII-only, no path separators, no header-breaking characters.
export function sanitizeAttachmentFilename(name: string): string {
  const cleaned = String(name || '')
    .replace(/[^A-Za-z0-9._-]+/g, '_')
    .replace(/\.{2,}/g, '_')
    .replace(/^[._]+|[._]+$/g, '')
    .slice(0, 120);
  return cleaned || 'attachment.txt';
}

export type AttachmentValidation =
  | { ok: true; items: MailAttachment[] }
  | { ok: false; error: string };

export function validateAttachments(list: MailAttachment[]): AttachmentValidation {
  const items: MailAttachment[] = [];
  let total = 0;
  for (const a of list) {
    if (!ALLOWED_ATTACHMENT_TYPES.has(a.contentType)) {
      return { ok: false, error: `Attachment type not allowed: ${a.contentType}` };
    }
    const bytes = Buffer.byteLength(a.content, 'utf8');
    if (bytes > MAX_ATTACHMENT_BYTES) {
      return { ok: false, error: `Attachment too large: ${a.filename}` };
    }
    total += bytes;
    if (total > MAX_TOTAL_ATTACHMENT_BYTES) {
      return { ok: false, error: 'Attachments exceed the total size limit' };
    }
    items.push({ ...a, filename: sanitizeAttachmentFilename(a.filename) });
  }
  return { ok: true, items };
}

function wrap76(b64: string): string {
  return b64.replace(/(.{76})/g, '$1\r\n').replace(/\r\n$/, '');
}

// Builds a complete RFC 5322 message for the Gmail API `raw` field:
// multipart/mixed { multipart/alternative {text, html}, attachment... }
export function buildMultipartRaw(opts: {
  to: string;
  encodedSubject: string;
  textBody: string;
  htmlBody: string;
  attachments: MailAttachment[];
  boundary?: string;
}): string {
  const mixed = opts.boundary || `mixed_${Date.now()}`;
  const alt = `alt_${Date.now()}`;
  const lines: string[] = [
    `To: ${opts.to}`,
    `Subject: ${opts.encodedSubject}`,
    `MIME-Version: 1.0`,
    `Content-Type: multipart/mixed; boundary="${mixed}"`,
    ``,
    `--${mixed}`,
    `Content-Type: multipart/alternative; boundary="${alt}"`,
    ``,
    `--${alt}`,
    `Content-Type: text/plain; charset="UTF-8"`,
    ``,
    opts.textBody,
    ``,
    `--${alt}`,
    `Content-Type: text/html; charset="UTF-8"`,
    ``,
    opts.htmlBody,
    ``,
    `--${alt}--`,
  ];
  for (const a of opts.attachments) {
    const name = sanitizeAttachmentFilename(a.filename);
    lines.push(
      `--${mixed}`,
      `Content-Type: ${a.contentType}; name="${name}"`,
      `Content-Disposition: attachment; filename="${name}"`,
      `Content-Transfer-Encoding: base64`,
      ``,
      wrap76(Buffer.from(a.content, 'utf8').toString('base64')),
      ``
    );
  }
  lines.push(`--${mixed}--`);
  return lines.join('\r\n');
}

// Incident record attached to a critical alarm email.
export function buildIncidentAttachment(alert: Record<string, any>): MailAttachment {
  const record = {
    schema: 'infraguard.incident.v1',
    generated_at: new Date().toISOString(),
    alert_id: alert.alert_id,
    bridge_id: alert.bridge_id,
    zone_id: alert.zone_id,
    sensor_id: alert.sensor_id,
    severity: alert.severity,
    status: alert.status,
    cause: alert.cause,
    value_display: alert.value_display,
    threshold_display: alert.threshold_display,
    health_score: alert.health_score,
    occurrence_count: alert.occurrence_count,
    source_mode: alert.source_mode,
    root_cause: alert.root_cause,
    contributing_factors: alert.contributing_factors ?? [],
    recommended_actions: alert.recommended_actions ?? [],
    created_at: alert.created_at,
    updated_at: alert.updated_at,
    note:
      alert.source_mode === 'DEMO'
        ? 'Illustrative demo data. Not certified for engineering decisions.'
        : undefined,
  };
  return {
    filename: `${alert.alert_id}-incident.json`,
    contentType: 'application/json',
    content: JSON.stringify(record, null, 2),
  };
}
