/**
 * Texto da versão mostrado ao usuário: só o número (ex.: "1.0.3").
 * O Android devolve o versionName completo, que pode trazer sufixos de build
 * como "-debug", "-test.42" ou "-beta.1"; esses ficam de fora da tela.
 */
export function cleanAppVersion(raw:string|null|undefined):string{
  const match=String(raw??'').trim().match(/^v?(\d+(?:\.\d+)*)/i);
  return match?match[1]:'';
}

/** "Versão 1.0.3", ou vazio quando não há número de versão. */
export function appVersionLabel(raw:string|null|undefined):string{
  const version=cleanAppVersion(raw);
  return version?`Versão ${version}`:'';
}
