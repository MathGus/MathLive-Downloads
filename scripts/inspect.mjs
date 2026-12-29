import { execFile } from 'node:child_process';
import { lstat, readdir } from 'node:fs/promises';
import { join, resolve } from 'node:path';
import { promisify } from 'node:util';

const execute = promisify(execFile);
const windows = process.platform === 'win32';
// Impressão digital pública do certificado de distribuição do MathLive 0.3.0.
const certificate = '52a3c81a85bfd3b4ac8e90b58ff4c68d990bc0301c7cfc6c8b31a4b9de1c7b1c';

async function output(tool, args, env = process.env) {
  try {
    const { stdout } = await execute(tool, args, { env, windowsHide: true, timeout: 90_000 });
    return stdout;
  } catch {
    // Não imprimir no log da publicação os dados devolvidos pelo arquivo em análise.
    throw new Error('Falha ao verificar o pacote com ' + tool + '.');
  }
}

async function buildTools() {
  const sdk = process.env.ANDROID_HOME || process.env.ANDROID_SDK_ROOT;
  if (!sdk) throw new Error('Defina ANDROID_HOME com o caminho do Android SDK.');
  const dir = join(sdk, 'build-tools');
  const versions = (await readdir(dir)).filter(v => /^\d+\.\d+\.\d+$/.test(v));
  versions.sort((a, b) => a.localeCompare(b, 'en', { numeric: true }));
  if (!versions.length) throw new Error('Instale uma versão estável do Android SDK Build Tools.');
  return join(dir, versions.at(-1));
}

export function checkAndroid(signatures, badging, version) {
  const lines = signatures.split(/\r?\n/);
  const digests = lines.filter(line => /^Signer #\d+ certificate SHA-256 digest:/.test(line));
  if (!lines.includes('Number of signers: 1') || digests.length !== 1 ||
      digests[0] !== 'Signer #1 certificate SHA-256 digest: ' + certificate ||
      !lines.includes('Verified using v2 scheme (APK Signature Scheme v2): true') ||
      !lines.includes('Verified using v3 scheme (APK Signature Scheme v3): true')) {
    throw new Error('Assinatura do APK diferente da esperada para o MathLive.');
  }

  const info = /^package: name='([^']+)' versionCode='([1-9]\d*)' versionName='([^']+)'(?:\s|$)/.exec(badging);
  if (!info || info[1] !== 'com.steaming.receiver' || info[3] !== version || Number(info[2]) > 2147483647) {
    throw new Error('Pacote, versão ou código de versão do APK inválido.');
  }
  return { versionCode: Number(info[2]) };
}

// A identidade declarada no recurso VERSIONINFO não substitui uma assinatura digital.
const readPE = String.raw`
import json, pefile, sys
pe = pefile.PE(sys.argv[1], fast_load=True)
pe.parse_data_directories(directories=[pefile.DIRECTORY_ENTRY['IMAGE_DIRECTORY_ENTRY_RESOURCE']])
fields = ['ProductName', 'CompanyName', 'FileVersion', 'ProductVersion']
tables = []
for group in getattr(pe, 'FileInfo', []):
    for item in group:
        if item.Key == b'StringFileInfo':
            for table in item.StringTable:
                tables.append({key: table.entries.get(key.encode(), b'').decode() for key in fields})
print(json.dumps(tables))
`;

export function checkWindows(tables, version) {
  if (!Array.isArray(tables) || !tables.length || !tables.every(t =>
    t?.ProductName === 'MathLive' && t.CompanyName === 'MathGus' &&
    t.FileVersion === version && t.ProductVersion === version)) {
    throw new Error('Identidade ou versão incorreta nos metadados do instalador do MathLive.');
  }
  return { versionCode: null };
}

export async function inspectPackage(platform, file, version) {
  if (typeof version !== 'string' || !/^(?:0|[1-9]\d*)\.(?:0|[1-9]\d*)\.(?:0|[1-9]\d*)$/.test(version) ||
      version.split('.').some(n => Number(n) > 65535)) throw new Error('Versão inválida.');
  const path = resolve(file);
  if (!(await lstat(path)).isFile()) throw new Error('Informe um arquivo de instalação regular.');
  if (platform === 'android') {
    const dir = await buildTools();
    const verify = ['verify', '--verbose', '--print-certs', path];
    const signatures = windows
      ? await output('java', ['-jar', join(dir, 'lib', 'apksigner.jar'), ...verify])
      : await output(join(dir, 'apksigner'), verify);
    const badging = await output(join(dir, windows ? 'aapt.exe' : 'aapt'), ['dump', 'badging', path]);
    return checkAndroid(signatures, badging, version);
  }
  if (platform === 'windows') {
    if (windows) {
      const cmd = '[Diagnostics.FileVersionInfo]::GetVersionInfo($env:MATHLIVE_FILE) | ' +
        'Select-Object ProductName,CompanyName,FileVersion,ProductVersion | ConvertTo-Json -Compress';
      const info = await output('powershell.exe', ['-NoProfile', '-NonInteractive', '-Command', cmd],
        { ...process.env, MATHLIVE_FILE: path });
      return checkWindows([JSON.parse(info)], version);
    }
    const info = await output('/usr/bin/python3', ['-I', '-c', readPE, path]);
    return checkWindows(JSON.parse(info), version);
  }
  throw new Error('Plataforma inválida.');
}
