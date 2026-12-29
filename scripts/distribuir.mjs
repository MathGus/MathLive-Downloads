import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { mkdtemp, open, rm, appendFile } from 'node:fs/promises';
import { join } from 'node:path';
import { tmpdir } from 'node:os';
import { pathToFileURL } from 'node:url';
import { setTimeout as wait } from 'node:timers/promises';
import { inspectPackage } from './inspect.mjs';

const repo = 'MathGus/MathLive-Downloads';
const owner = 179170509;
const platforms = ['windows', 'android'];
const stable = /^(?:0|[1-9]\d*)\.(?:0|[1-9]\d*)\.(?:0|[1-9]\d*)$/;
export function versionParts(version) {
  assert(typeof version === 'string' && stable.test(version), 'Versão inválida.');
  const parts = version.split('.').map(Number);
  assert(parts.every(n => n <= 65535), 'Versão fora do limite.');
  return parts;
}
export function compare(a, b) {
  const x = versionParts(a), y = versionParts(b);
  return x[0] - y[0] || x[1] - y[1] || x[2] - y[2];
}
export function expected(platform, version) {
  assert(platforms.includes(platform));
  versionParts(version);
  const win = platform === 'windows';
  const filename = win ? 'MathLive-Setup-' + version + '.exe' : 'MathLive-Android-' + version + '.apk';
  const tag = platform + '-v' + version;
  return {
    filename, tag, field: win ? 'installerUrl' : 'apkUrl',
    max: (win ? 512 : 100) * 1024 ** 2,
    url: 'https://github.com/' + repo + '/releases/download/' + tag + '/' + filename,
  };
}
export function latest(releases, platform) {
  const prefix = platform + '-v';
  const list = releases.filter(r => !r.draft && !r.prerelease && r.tag_name.startsWith(prefix))
    .map(r => r.tag_name.slice(prefix.length)).filter(v => stable.test(v)).sort(compare);
  assert(list.length, 'Nenhuma versão estável de ' + platform + '.');
  return list.at(-1);
}
export function inspectRelease(release, platform, version) {
  const rule = expected(platform, version);
  assert(!release.draft && !release.prerelease && release.published_at && release.author?.id === owner);
  assert.equal(release.tag_name, rule.tag);
  assert.equal(release.assets.length, 1, 'A release deve ter apenas o pacote do aplicativo.');
  const asset = release.assets[0];
  assert(asset.uploader?.id === owner && asset.state === 'uploaded', 'Confira a origem do arquivo.');
  assert.equal(asset.name, rule.filename);
  assert.equal(asset.browser_download_url, rule.url);
  assert(Number.isSafeInteger(asset.size) && asset.size > 1024 && asset.size <= rule.max);
  assert(/^sha256:[a-f0-9]{64}$/i.test(asset.digest), 'O GitHub ainda não confirmou a integridade.');
  const label = asset.label || '';
  assert(!label || /^versionCode=[1-9]\d{0,9}$/.test(label), 'Rótulo inesperado no anexo.');
  const code = label ? Number(label.slice('versionCode='.length)) : null;
  assert(code === null || code <= 2147483647);
  const notes = (release.body ?? '').trim().replaceAll('\r\n', '\n');
  assert(notes.length <= 1800 && !/[\x00-\x09\x0b-\x1f\x7f]/.test(notes), 'Revise as notas da versão.');
  return { ...rule, code, notes, bytes: asset.size, sha256: asset.digest.slice(7).toUpperCase() };
}

export function assetLocation(location) {
  const url = new URL(location);
  assert(url.protocol === 'https:' && url.origin === 'https://release-assets.githubusercontent.com' && !url.username && !url.password && !url.hash);
  return url;
}
async function download(info, file) {
  const options = { redirect: 'manual', signal: AbortSignal.timeout(240_000) };
  const first = await fetch(info.url, options);
  await first.body?.cancel();
  assert([301,302,303,307,308].includes(first.status), 'Download público indisponível.');
  const result = await fetch(assetLocation(first.headers.get('location')), options);
  assert.equal(result.status, 200);
  const hash = createHash('sha256');
  let bytes = 0;
  const out = await open(file, 'wx', 0o600);
  try {
    for await (const block of result.body) {
      bytes += block.length;
      assert(bytes <= info.bytes, 'O download ultrapassou o tamanho esperado.');
      hash.update(block);
      await out.writeFile(block);
    }
  } finally { await out.close(); }
  assert.equal(bytes, info.bytes);
  assert.equal(hash.digest('hex').toUpperCase(), info.sha256, 'O conteúdo diverge do original.');
}
async function github(path) {
  const headers = { Accept: 'application/vnd.github+json' };
  if (process.env.GH_TOKEN) headers.Authorization = 'Bearer ' + process.env.GH_TOKEN;
  const response = await fetch('https://api.github.com/repos/' + repo + '/releases' + path, {
    redirect: 'error', headers, signal: AbortSignal.timeout(20000),
  });
  assert.equal(response.status, 200, 'Falha ao consultar as releases. HTTP ' + response.status);
  return response.json();
}
async function listReleases() {
  const results = [];
  for (let page = 1; page <= 50; page++) {
    const items = await github('?per_page=100&page=' + page);
    results.push(...items);
    if (items.length < 100) return results;
  }
  throw Error('Confira a paginação das releases.');
}
async function check(platform, version) {
  const { tag } = expected(platform, version);
  const dir = await mkdtemp(join(tmpdir(), 'mathlive-'));
  try {
    let info;
    for (let attempt = 1; attempt <= 3; attempt++) {
      const file = join(dir, attempt + '-' + expected(platform, version).filename);
      try {
        info = inspectRelease(await github('/tags/' + tag), platform, version);
        await download(info, file);
      } catch (error) {
        if (attempt === 3) throw error;
        await wait(5000 * attempt);
        continue;
      }
      const { versionCode } = await inspectPackage(platform, file, version);
      if (platform === 'android') {
        assert(Number.isInteger(versionCode) && versionCode > 0 && versionCode <= 2147483647);
        if (info.code !== null) assert.equal(info.code, versionCode);
      }
      const { bytes, notes, sha256, field, url } = info;
      console.log(tag + ' conferido, ' + bytes + ' bytes.');
      return { versionName: version, versionCode: versionCode ?? info.code, sha256, bytes, notes, [field]: url };
    }
  } finally { await rm(dir, { recursive: true, force: true }); }
}
async function main() {
  const release = process.env.RELEASE_TAG || '';
  const filter = process.env.PLATFORM || 'ambos';
  const updates = {};
  if (release) {
    const match = /^(windows|android)-v(.+)$/.exec(release);
    assert(match, 'Tag inválida.');
    const [, platform, version] = match;
    updates[platform] = await check(platform, version);
  } else {
    assert(['ambos', ...platforms].includes(filter));
    const releases = await listReleases();
    for (const p of platforms) {
      if (filter === 'ambos' || filter === p) updates[p] = await check(p, latest(releases, p));
    }
  }
  if (process.env.GITHUB_OUTPUT) {
    await appendFile(process.env.GITHUB_OUTPUT, 'packages=' + Buffer.from(JSON.stringify(updates)).toString('base64') + '\n');
  }
}
if (process.argv[1] && pathToFileURL(process.argv[1]).href === import.meta.url) await main();
