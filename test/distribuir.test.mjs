import test from 'node:test';
import assert from 'node:assert/strict';
import { latest, compare, inspectRelease, assetLocation } from '../scripts/distribuir.mjs';
import { validate, merge } from '../scripts/central.mjs';

const github = 'https://github.com/MathGus/MathLive-Downloads/releases/download/';
const owner = { id: 179170509 };
const hash = 'A2'.repeat(32);
const windows = (v, code = null) => ({
  versionName: v, versionCode: code, bytes: 82_000_000, sha256: hash, notes: 'Versão para Windows.',
  installerUrl: github + 'windows-v' + v + '/MathLive-Setup-' + v + '.exe',
});
const android = (v, code) => ({
  versionName: v, versionCode: code, bytes: 18_000_000, sha256: 'BC'.repeat(32), notes: 'Versão para Android.',
  apkUrl: github + 'android-v' + v + '/MathLive-Android-' + v + '.apk',
});
const current = Object.freeze({
  windows: Object.freeze(windows('0.3.0', 11)), android: Object.freeze(android('0.3.0', 9)),
});
const asset = {
  uploader: owner, state: 'uploaded', name: 'MathLive-Setup-0.3.0.exe', label: 'versionCode=11',
  browser_download_url: current.windows.installerUrl, size: current.windows.bytes, digest: 'sha256:' + hash.toLowerCase(),
};
const release = {
  tag_name: 'windows-v0.3.0', author: owner, draft: false, prerelease: false,
  published_at: '2026-01-01T00:00:00Z', body: '  Primeira linha.\r\nSegunda linha.  ', assets: [asset],
};
const inspect = r => inspectRelease(r, 'windows', '0.3.0');

test('compara numericamente os três componentes da versão', () => {
  assert(compare('10.0.0', '9.99.99') > 0);
  assert(compare('1.9.2', '1.10.0') < 0);
  assert(compare('1.0.11', '1.0.9') > 0);
  assert.equal(compare('0.3.0', '0.3.0'), 0);
  for (const v of ['v0.3.0', '0.3', '1.01.1', '1.2.3-beta', '0.0.65536', 3]) {
    assert.throws(() => compare(v, '0.3.0'));
  }
});

test('seleciona a maior versão estável de cada plataforma, independentemente da ordem', () => {
  const releases = [
    { tag_name: 'android-v0.11.0' }, { tag_name: 'windows-v0.10.0' }, { tag_name: 'windows-v0.9.5' },
    { tag_name: 'windows-v1.0.0', draft: true }, { tag_name: 'windows-v0.12.0', prerelease: true },
    { tag_name: 'android-v99.0.0-rc1' }, { tag_name: 'v2.0.0' },
  ];
  assert.equal(latest(releases, 'windows'), '0.10.0');
  assert.equal(latest(releases, 'android'), '0.11.0');
  assert.throws(() => latest([release], 'android'));
});

test('confere o anexo publicado e normaliza o SHA-256 e as notas', () => {
  const info = inspect(release);
  assert.equal(info.sha256, hash);
  assert.equal(info.code, 11);
  assert.equal(info.bytes, asset.size);
  assert.equal(info.url, current.windows.installerUrl);
  assert.equal(info.field, 'installerUrl');
  assert.equal(info.notes, 'Primeira linha.\nSegunda linha.');
  const apk = { ...asset, name: 'MathLive-Android-0.3.0.apk', label: null, browser_download_url: current.android.apkUrl };
  const mobile = inspectRelease({ ...release, tag_name: 'android-v0.3.0', assets: [apk] }, 'android', '0.3.0');
  assert.equal(mobile.field, 'apkUrl');
  assert.equal(mobile.code, null);
});

test('recusa releases de terceiros, incompletas ou incompatíveis com a tag', () => {
  for (const change of [
    { author: { id: 1 } }, { published_at: null }, { prerelease: true }, { draft: true },
    { tag_name: 'windows-v0.3.1' }, { assets: [] }, { assets: [asset, asset] },
    { body: 'a'.repeat(1801) }, { body: 'linha\u0000inválida' },
  ]) assert.throws(() => inspect({ ...release, ...change }));
});

test('recusa anexo de outra origem, tamanho, código ou resumo inválido', () => {
  for (const change of [
    { uploader: { id: 1 } }, { state: 'open' }, { name: 'outro.exe' },
    { browser_download_url: asset.browser_download_url.replace('/MathGus/', '/terceiro/') },
    { digest: null }, { digest: 'md5:' + hash }, { digest: 'sha256:' + hash.slice(1) },
    { digest: 'sha256:' + 'Z'.repeat(64) }, { size: 1024 }, { size: 512 * 1024 ** 2 + 1 },
    { label: 'versionCode=2147483648' }, { label: 'versionCode=0' }, { label: 'versionCode=03' },
  ]) assert.throws(() => inspect({ ...release, assets: [{ ...asset, ...change }] }));
});

test('aceita a URL temporária do GitHub e recusa destinos falsos', () => {
  const host = 'release-assets.githubusercontent.com';
  const valid = 'https://' + host + '/arquivo?assinatura=abc%2F123';
  assert.equal(assetLocation(valid).href, valid);
  for (const url of [
    'blob:https://' + host + '/arquivo', 'http://' + host, 'https://' + host + '.example.org', 'https://' + host + ':8443',
    'https://conta@' + host, 'https://' + host + '@example.org', valid + '#fragmento', '/arquivo',
  ]) assert.throws(() => assetLocation(url));
});

test('o manifesto exige campos exatos, URL oficial, SHA-256, tamanho e código válido', () => {
  validate('windows', current.windows);
  validate('android', current.android);
  for (const change of [
    { apkUrl: current.android.apkUrl + '?extra=1' }, { installerUrl: current.windows.installerUrl },
    { sha256: hash.toLowerCase() }, { sha256: hash.slice(1) }, { bytes: 1024 }, { bytes: 100 * 1024 ** 2 + 1 },
    { versionCode: 1.5 }, { versionCode: null }, { versionCode: '9' }, { notes: 'a\tb' },
  ]) assert.throws(() => validate('android', { ...current.android, ...change }));
});

test('a publicação de uma plataforma preserva a outra e não altera a entrada', () => {
  const pkg = Object.freeze(windows('0.4.0'));
  const first = merge(current, { windows: pkg });
  assert.deepEqual(first.windows, windows('0.4.0', 12));
  assert.equal(first.android, current.android);
  assert.equal(pkg.versionCode, null);
  const second = merge(first, { android: android('0.3.1', 13) });
  assert.deepEqual(second.android, android('0.3.1', 13));
  assert.equal(second.windows, first.windows);
});

test('recusa downgrade, código repetido, lote inválido e plataforma desconhecida', () => {
  for (const packages of [
    { windows: windows('0.2.9', 100) }, { android: android('0.2.9', 100) },
    { windows: windows('0.3.1', 11) }, { android: android('0.3.1', 8) },
    { windows: windows('0.3.1'), android: android('0.3.1', 9) }, { linux: current.windows }, {},
  ]) assert.throws(() => merge(current, packages));
  assert.throws(() => merge({ windows: current.windows }, { android: current.android }));
});

test('repetir uma publicação mantém o manifesto e não aceita a troca do pacote', () => {
  const packages = { windows: windows('0.4.0'), android: android('0.4.0', 10) };
  const first = merge(current, packages);
  const again = merge(first, { ...packages, windows: { ...packages.windows, notes: 'Notas editadas.' } });
  assert.equal(again.windows, first.windows);
  assert.equal(again.android, first.android);
  for (const change of [{ bytes: 50_000 }, { sha256: 'C'.repeat(64) }, { versionCode: 25 }]) {
    assert.throws(() => merge(first, { windows: { ...packages.windows, ...change } }));
    assert.throws(() => merge(first, { android: { ...packages.android, ...change } }));
  }
});
