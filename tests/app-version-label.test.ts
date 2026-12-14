import test from 'node:test';
import assert from 'node:assert/strict';
import {readFileSync} from 'node:fs';
import {appVersionLabel,cleanAppVersion} from '../src/services/appVersionLabel';

test('version label shows only "Versão" and the number, without build suffixes',()=>{
  assert.equal(appVersionLabel('1.0.3'),'Versão 1.0.3');
  assert.equal(appVersionLabel('1.0.3-debug'),'Versão 1.0.3');
  assert.equal(appVersionLabel('0.5.0-test.42-debug'),'Versão 0.5.0');
  assert.equal(appVersionLabel('0.5.0-beta.1'),'Versão 0.5.0');
  assert.equal(appVersionLabel(' v2.1 (debug)'),'Versão 2.1');
  assert.equal(cleanAppVersion('debug'),'');
  assert.equal(appVersionLabel(''),'');
  assert.equal(appVersionLabel(undefined),'');
});

test('settings screen uses the clean version label everywhere',()=>{
  const settings=readFileSync(new URL('../src/components/ProfileSettingsHub.tsx',import.meta.url),'utf8');
  assert.match(settings,/setAppVersion\(appVersionLabel\(info\.appVersion\)\)/);
  assert.doesNotMatch(settings,/[vV]ersão \$\{appVersion\}/);
});
