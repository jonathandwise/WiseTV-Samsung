'use strict';
// The plain JavaScript cryptography against Node's.
const test = require('node:test');
const assert = require('node:assert/strict');
const crypto = require('node:crypto');
const { plain, hex } = require('../src/engine/crypt');

test('SHA-256', async () => { for (const n of [0, 1, 55, 56, 63, 64, 65, 1000]) { const d = crypto.randomBytes(n); assert.equal(hex(await plain.sha256(d)), crypto.createHash('sha256').update(d).digest('hex')); } });
test('PBKDF2', async () => { for (const n of [1, 64, 65]) { const p = crypto.randomBytes(n); const s = crypto.randomBytes(16); assert.equal(hex(await plain.pbkdf2(p, s, 3000)), crypto.pbkdf2Sync(p, s, 3000, 32, 'sha256').toString('hex')); } });
test('AES-256-GCM', async () => {
  for (const n of [0, 1, 16, 17, 5000]) {
    const [k, iv, d] = [crypto.randomBytes(32), crypto.randomBytes(12), crypto.randomBytes(n)];
    const c = crypto.createCipheriv('aes-256-gcm', k, iv);
    const want = Buffer.concat([c.update(d), c.final(), c.getAuthTag()]);
    assert.equal(hex(await plain.encrypt(k, iv, d)), want.toString('hex'));
    assert.equal(hex(await plain.decrypt(k, iv, want)), d.toString('hex'));
    want[0] ^= 1;
    await assert.rejects(plain.decrypt(k, iv, want));
  }
});
test("a backup made by the Windows app's code opens here", async () => {
  const file = require('../src/engine/backupfile');
  // Windows' lock(): the same steps with Node's crypto.
  const salt = crypto.randomBytes(16);
  const iv = crypto.randomBytes(12);
  const c = crypto.createCipheriv('aes-256-gcm', crypto.pbkdf2Sync('pass', salt, 200000, 32, 'sha256'), iv);
  const data = Buffer.concat([c.update(JSON.stringify({ playlists: [{ username: 'me', password: 'pw' }] }), 'utf8'), c.final(), c.getAuthTag()]);
  const text = JSON.stringify({ wisetvBackup: 1, device: 'Windows', created: 1, playlists: [{ name: 'X', type: 'xtream', address: 'http://x' }], logins: { lock: 'PBKDF2-SHA256/AES-256-GCM', iterations: 200000, salt: salt.toString('hex'), iv: iv.toString('hex'), data: data.toString('hex') } });
  assert.equal((await file.unlock(file.read(text), 'pass')).playlists[0].login.password, 'pw');
});
