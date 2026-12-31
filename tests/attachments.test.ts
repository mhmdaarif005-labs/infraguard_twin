import { test } from 'node:test';
import assert from 'node:assert/strict';
import {
  sanitizeAttachmentFilename,
  validateAttachments,
  buildMultipartRaw,
  buildIncidentAttachment,
  MAX_ATTACHMENT_BYTES,
} from '../server/attachments.ts';

test('filenames are reduced to a safe ASCII form', () => {
  assert.equal(sanitizeAttachmentFilename('../../etc/passwd'), 'etc_passwd');
  assert.equal(sanitizeAttachmentFilename('a\r\nBcc: x@y.z.json'), 'a_Bcc_x_y.z.json');
  assert.equal(sanitizeAttachmentFilename('"quoted" name.csv'), 'quoted_name.csv');
  assert.equal(sanitizeAttachmentFilename(''), 'attachment.txt');
});

test('disallowed types, oversized files and oversize totals are rejected', () => {
  const bad = validateAttachments([{ filename: 'x.exe', contentType: 'application/x-msdownload', content: 'a' }]);
  assert.equal(bad.ok, false);
  const big = validateAttachments([
    { filename: 'big.json', contentType: 'application/json', content: 'x'.repeat(MAX_ATTACHMENT_BYTES + 1) },
  ]);
  assert.equal(big.ok, false);
  const total = validateAttachments([
    { filename: 'a.json', contentType: 'application/json', content: 'x'.repeat(MAX_ATTACHMENT_BYTES) },
    { filename: 'b.json', contentType: 'application/json', content: 'x'.repeat(MAX_ATTACHMENT_BYTES) },
    { filename: 'c.json', contentType: 'application/json', content: 'x'.repeat(MAX_ATTACHMENT_BYTES) },
    { filename: 'd.json', contentType: 'application/json', content: 'x'.repeat(MAX_ATTACHMENT_BYTES) },
    { filename: 'e.json', contentType: 'application/json', content: 'x'.repeat(MAX_ATTACHMENT_BYTES) },
  ]);
  assert.equal(total.ok, false);
});

test('multipart message carries the attachment base64 intact', () => {
  const content = JSON.stringify({ alert_id: 'ALT-1001', note: 'é ünïcode ✓' }, null, 2);
  const raw = buildMultipartRaw({
    to: 'a@b.com',
    encodedSubject: '=?UTF-8?B?dGVzdA==?=',
    textBody: 'hello',
    htmlBody: '<p>hello</p>',
    attachments: [{ filename: 'ALT-1001-incident.json', contentType: 'application/json', content }],
    boundary: 'MIX',
  });
  assert.match(raw, /Content-Type: multipart\/mixed; boundary="MIX"/);
  assert.match(raw, /Content-Disposition: attachment; filename="ALT-1001-incident\.json"/);
  assert.match(raw, /Content-Transfer-Encoding: base64/);
  assert.match(raw, /--MIX--/);
  const marker = 'Content-Transfer-Encoding: base64\r\n\r\n';
  const start = raw.indexOf(marker) + marker.length;
  const end = raw.indexOf('\r\n--MIX', start);
  const decoded = Buffer.from(raw.slice(start, end).replace(/\r\n/g, ''), 'base64').toString('utf8');
  assert.equal(decoded, content);
});

test('incident attachment is valid JSON and labels demo data', () => {
  const att = buildIncidentAttachment({
    alert_id: 'ALT-1001',
    bridge_id: 'BRG-GODAVARI-01',
    severity: 'CRITICAL',
    status: 'UNACKNOWLEDGED',
    cause: 'Vertical Deck Impact Spike (AZ)',
    source_mode: 'DEMO',
    recommended_actions: ['Dispatch inspection team'],
  });
  assert.equal(att.filename, 'ALT-1001-incident.json');
  assert.equal(att.contentType, 'application/json');
  const parsed = JSON.parse(att.content);
  assert.equal(parsed.alert_id, 'ALT-1001');
  assert.match(parsed.note, /Illustrative demo data/);
});
