import test from 'node:test';
import assert from 'node:assert/strict';
import { createSaktvServer } from '../src/server.js';

test('server exposes history/audit and protects diagnosis and AI consent boundaries', async (t) => {
  const server = createSaktvServer();
  await new Promise((resolve, reject) => {
    server.once('error', reject);
    server.listen(0, '127.0.0.1', resolve);
  });
  t.after(async () => {
    server.closeAllConnections();
    await new Promise((resolve) => server.close(resolve));
  });
  const address = server.address();
  const baseUrl = `http://127.0.0.1:${address.port}`;

  const capabilitiesResponse = await fetch(`${baseUrl}/api/capabilities`);
  assert.equal(capabilitiesResponse.status, 200);
  const capabilities = await capabilitiesResponse.json();
  assert.equal(capabilities.ai.consentRequired, true);
  assert.equal(capabilities.diagnosis, true);

  const historyResponse = await fetch(`${baseUrl}/api/health-history`);
  assert.equal(historyResponse.status, 200);
  const history = await historyResponse.json();
  assert.equal(history.version, 1);
  assert.equal(history.retention, 90);
  assert.ok(Array.isArray(history.snapshots));
  assert.ok(history.snapshots.length <= history.retention);
  assert.ok(history.snapshots.every((snapshot) => (
    snapshot && typeof snapshot.checkedAt === 'string' && Number.isFinite(Date.parse(snapshot.checkedAt))
  )));

  const compatibilityResponse = await fetch(`${baseUrl}/api/compatibility`);
  assert.equal(compatibilityResponse.status, 200);
  assert.ok((await compatibilityResponse.json()).summary.channels >= 0);

  const unsanitizedValues = {
    channel: 'Unknown https://private.example.test/stream?token=server-url-secret',
    symptoms: 'Authorization: Bearer server-auth-secret. Cookie: session=server-cookie-secret',
    consentToAI: false,
  };
  const diagnosisResponse = await fetch(`${baseUrl}/api/diagnose`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify(unsanitizedValues),
  });
  assert.equal(diagnosisResponse.status, 200);
  const diagnosis = await diagnosisResponse.json();
  assert.equal(diagnosis.aiStatus, 'not-requested');
  const output = JSON.stringify(diagnosis);
  for (const secret of ['private.example.test', 'server-url-secret', 'server-auth-secret', 'server-cookie-secret']) {
    assert.equal(output.includes(secret), false, `${secret} tidak boleh muncul pada laporan`);
  }

  const consentWithoutEvidence = await fetch(`${baseUrl}/api/diagnose`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ channel: '__saktv_no_probe_match__', consentToAI: true }),
  });
  assert.equal(consentWithoutEvidence.status, 200);
  const noEvidence = await consentWithoutEvidence.json();
  assert.equal(noEvidence.aiSummary, '');
  assert.ok(['not-configured', 'insufficient-data'].includes(noEvidence.aiStatus));

  const noMetadataConsent = await fetch(`${baseUrl}/api/metadata-suggestions`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ metadata: { name: 'Metro TV' } }),
  });
  assert.equal(noMetadataConsent.status, 400);
  assert.match((await noMetadataConsent.json()).error, /persetujuan/i);

  const wrongContentType = await fetch(`${baseUrl}/api/diagnose`, {
    method: 'POST',
    headers: { 'Content-Type': 'text/plain' },
    body: '{"channel":"Metro TV"}',
  });
  assert.equal(wrongContentType.status, 415);

  const nonObjectBody = await fetch(`${baseUrl}/api/diagnose`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: 'null',
  });
  assert.equal(nonObjectBody.status, 400);

  const invalidJson = await fetch(`${baseUrl}/api/diagnose`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: '{broken',
  });
  assert.equal(invalidJson.status, 400);

  const oversized = await fetch(`${baseUrl}/api/diagnose`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ channel: 'Oversized', symptoms: 'x'.repeat(9_000) }),
  });
  assert.equal(oversized.status, 413);
});
