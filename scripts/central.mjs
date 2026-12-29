import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { readFileSync, writeFileSync } from 'node:fs';
import { pathToFileURL } from 'node:url';
import { setTimeout as wait } from 'node:timers/promises';
import { expected, compare } from './distribuir.mjs';

const file = 'mathlive-release.json';
const platforms = ['windows', 'android'];

export function validate(platform, item) {
  const rule = expected(platform, item.versionName);
  assert.equal(item[rule.field], rule.url);
  assert.deepEqual(Object.keys(item).sort(), ['bytes', 'notes', 'sha256', 'versionCode', 'versionName', rule.field].sort());
  assert(Number.isInteger(item.bytes) && item.bytes > 1024 && item.bytes <= rule.max);
  assert(Number.isInteger(item.versionCode) && item.versionCode > 0 && item.versionCode <= 2147483647);
  assert(typeof item.sha256 === 'string' && /^[0-9A-F]{64}$/.test(item.sha256));
  assert(typeof item.notes === 'string' && item.notes.length <= 1800 && !/[\x00-\x09\x0b-\x1f\x7f]/.test(item.notes));
}

export function merge(current, packages) {
  assert.deepEqual(Object.keys(current).sort(), ['android','windows']);
  for (const p of platforms) validate(p, current[p]);
  assert(Object.keys(packages).length);
  const next = { ...current };
  for (const [p, payload] of Object.entries(packages)) {
    assert(platforms.includes(p));
    const prev = current[p], item = { ...payload };
    const order = compare(item.versionName, prev.versionName);
    if (p === 'windows' && item.versionCode === null) {
      item.versionCode = prev.versionCode + (order > 0 ? 1 : 0);
    }
    validate(p, item);
    assert(order >= 0, 'A versão enviada é anterior à que já está no Hub.');
    if (order === 0) {
      // Uma alteração de texto na release não muda um pacote já distribuído.
      assert.deepEqual({ ...item, notes: prev.notes }, prev, 'O pacote mudou. Publique uma versão nova.');
      continue;
    }
    assert(item.versionCode > prev.versionCode, 'Incremente o código da versão.');
    next[p] = item;
  }
  return next;
}

function git(...args) {
  return execFileSync('git', args, { stdio: ['ignore','pipe','pipe'], encoding: 'utf8' }).trim();
}
export function publish(packages, simulate) {
  assert.equal(git('status','--porcelain'), '', 'Há alterações inesperadas nos arquivos locais.');
  for (let attempt = 1; attempt <= 4; attempt++) {
    const base = git('rev-parse', 'HEAD');
    const current = JSON.parse(readFileSync(file, 'utf8'));
    const next = merge(current, packages);
    const changes = platforms.filter(p => next[p] !== current[p]);
    if (!changes.length) {
      console.log('O manifesto já contém os pacotes conferidos.');
      return current;
    }
    const description = changes.map(p => p + ' ' + next[p].versionName).join(' e ');
    console.log('Atualização conferida para ' + description);
    if (simulate) return current;
    writeFileSync(file, JSON.stringify(next, null, 2) + '\n');
    git('add', '--', file);
    assert.equal(git('diff','--cached','--name-only'), file);
    git('-c', 'user.name=MathGus', '-c', 'user.email=179170509+MathGus@users.noreply.github.com',
        'commit', '-m', 'Atualiza o MathLive para ' + description, '--', file);
    try {
      git('push', 'origin', 'HEAD:main');
      return next;
    } catch {
      // Outra alteração na main pode ter sido publicada entre a leitura e o envio.
      git('fetch', '--no-tags', '--depth=1', 'origin', 'main');
      if (git('rev-parse', 'FETCH_HEAD') === base) throw Error('Falha ao enviar o manifesto.');
      git('switch', '--detach', 'FETCH_HEAD');
    }
  }
  throw Error('Há outras publicações em andamento. Repita a sincronização.');
}
async function get(url) {
  const response = await fetch(url, { redirect: 'error', signal: AbortSignal.timeout(12000) });
  assert(response.ok, 'Resposta HTTP ' + response.status);
  return response;
}
export async function confirm(next, attempts = 20) {
  for (let step = 1; step <= attempts; step++) {
    try {
      const html = await (await get('https://mathgus.com/downloads/')).text();
      for (const p of platforms) {
        const hub = await (await get('https://mathgus.com/updates/mathlive/' + p + '/latest.json')).json();
        const live = await (await get('https://live.mathgus.com/updates/' + p + '/latest.json')).json();
        validate(p, hub);
        assert.deepEqual(live, hub);
        const order = compare(hub.versionName, next[p].versionName);
        if (order === 0) assert.deepEqual(hub, next[p]);
        else assert(order > 0 && hub.versionCode > next[p].versionCode);
        const url = expected(p, hub.versionName).url;
        assert(html.includes('href="' + url + '"'));
        assert(html.includes('Versão ' + hub.versionName + ' · ' + (p === 'windows' ? 'EXE' : 'APK') +
          ' · ' + Math.round(hub.bytes / 1_000_000) + ' MB'));
      }
      console.log('Central e canais de atualização conferidos.');
      return;
    } catch (error) {
      if (step === attempts) throw error;
      await wait(15000);
    }
  }
}
async function deploy() {
  const hook = process.env.HUB_DEPLOY_HOOK || '';
  assert(/^https:\/\/api\.cloudflare\.com\/client\/v4\/pages\/webhooks\/deploy_hooks\/[a-f0-9-]{32,40}$/i.test(hook),
    'Confira a integração do Pages no ambiente central.');
  // Aguarda a leitura da revisão recém-publicada antes de pedir a compilação.
  const local = JSON.parse(readFileSync(file, 'utf8'));
  for (let retry = 0; retry < 8; retry++) {
    try {
      const response = await fetch('https://api.github.com/repos/MathGus/MathLive-Downloads/contents/mathlive-release.json?ref=main&t=' + Date.now(), {
        headers: { Accept: 'application/vnd.github.raw+json' }, redirect: 'error', signal: AbortSignal.timeout(12000),
      });
      assert.equal(response.status, 200);
      assert.deepEqual(await response.json(), local);
      break;
    } catch {
      if (retry === 7) throw Error('O manifesto atualizado ainda não está disponível publicamente.');
      await wait(5000);
    }
  }
  const result = await fetch(hook, { method: 'POST', redirect: 'error', signal: AbortSignal.timeout(30000) })
    .catch(() => { throw Error('A Cloudflare não confirmou a publicação.'); });
  assert(result.ok && (await result.json()).success === true, 'A Cloudflare recusou a publicação.');
  console.log('Publicação da Central solicitada.');
}
if (process.argv[1] && pathToFileURL(process.argv[1]).href === import.meta.url) {
  switch (process.argv[2]) {
    case 'atualizar':
      assert(['true','false'].includes(process.env.DRY_RUN));
      publish(JSON.parse(Buffer.from(process.env.PACKAGES, 'base64').toString('utf8')), process.env.DRY_RUN === 'true');
      break;
    case 'publicar': await deploy(); break;
    case 'conferir': await confirm(JSON.parse(readFileSync(file, 'utf8'))); break;
    default: throw Error('Informe atualizar, publicar ou conferir.');
  }
}
