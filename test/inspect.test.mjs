import test from 'node:test';
import assert from 'node:assert/strict';
import { fileURLToPath } from 'node:url';
import { checkAndroid, checkWindows, inspectPackage } from '../scripts/inspect.mjs';

const signatures = [
  'Verifies',
  'Verified using v1 scheme (JAR signing): false',
  'Verified using v2 scheme (APK Signature Scheme v2): true',
  'Verified using v3 scheme (APK Signature Scheme v3): true',
  'Verified using v3.1 scheme (APK Signature Scheme v3.1): false',
  'Number of signers: 1',
  'Signer #1 certificate SHA-256 digest: 52a3c81a85bfd3b4ac8e90b58ff4c68d990bc0301c7cfc6c8b31a4b9de1c7b1c',
].join('\r\n');
const apk = "package: name='com.steaming.receiver' versionCode='9' versionName='0.3.0' platformBuildVersionName='15'";
const metadata = { ProductName: 'MathLive', CompanyName: 'MathGus', FileVersion: '0.3.0', ProductVersion: '0.3.0' };

test('lê o código de versão do pacote Android assinado', () => {
  assert.deepEqual(checkAndroid(signatures, apk, '0.3.0'), { versionCode: 9 });
  assert.deepEqual(checkAndroid(signatures.replaceAll('\r\n', '\n'), apk.replace("'9'", "'12'"), '0.3.0'), { versionCode: 12 });
});

test('exige um único certificado conhecido e assinaturas v2 e v3 válidas', () => {
  for (const other of [
    signatures.replace('52a3c81a', 'abcdef00'),
    signatures.replace('signers: 1', 'signers: 2'),
    signatures + '\nSigner #2 certificate SHA-256 digest: 1234',
    signatures.replace('v2): true', 'v2): false'),
    signatures.replace('v3): true', 'v3): false'),
  ]) assert.throws(() => checkAndroid(other, apk, '0.3.0'), /Assinatura/);
});

test('recusa aplicativo, versão e códigos de versão incompatíveis', () => {
  for (const other of [
    apk.replace('receiver', 'other'),
    apk.replace('0.3.0', '0.3.1'),
    ...['0', '-1', '1.5', '01', '2147483648'].map(n => apk.replace("'9'", "'" + n + "'")),
  ]) assert.throws(() => checkAndroid(signatures, other, '0.3.0'), /Pacote/);
});

test('confere produto, empresa e as duas versões em todos os idiomas do PE', () => {
  assert.deepEqual(checkWindows([metadata], '0.3.0'), { versionCode: null });
  assert.throws(() => checkWindows([], '0.3.0'), /metadados/);
  for (const key of Object.keys(metadata)) {
    const changed = { ...metadata, [key]: metadata[key] + '.0' };
    assert.throws(() => checkWindows([metadata, changed], '0.3.0'), /metadados/);
  }
});

test('rejeita plataforma desconhecida e versões que o atualizador não aceita', async () => {
  const file = fileURLToPath(import.meta.url);
  await assert.rejects(inspectPackage('outro', file, '0.3.0'), /Plataforma/);
  for (const v of ['0.3', 'v0.3.0', '0.03.0', '65536.0.0', '0.3.0-beta', null]) {
    await assert.rejects(inspectPackage('windows', file, v), /Versão/);
  }
});
