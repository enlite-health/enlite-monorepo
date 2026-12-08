/**
 * R-6 (PHI PR-A, T211): registro dos módulos que levam dado para FORA do perímetro (LLM, Talentum) e do
 * que um arquivo que os usa NÃO pode citar (campo clínico de entrada). Fonte única do teste
 * `noClinicalInVendorAdapters.test.ts`; vendor novo entra AQUI.
 */

/** Módulos-vendor: arquivo que importa um deles (ou é um deles) é "adaptador de vendor". */
export const PHI_VENDOR_MODULES = ['vertex-gemini', 'TalentumApiClient'] as const;

/**
 * Campo clínico de ENTRADA. Sem flag `i` de propósito: `Patolog` pega o rótulo de prompt "Patologías" e não
 * o catálogo `CATALOGO_TIPO_PATOLOGIA`. `pathology_types` (snake_case) fica de fora: é campo de SAÍDA do
 * schema do parser (o modelo devolve), não dado do paciente indo ao vendor.
 */
export const CLINICAL_INPUT_FIELDS = /\bp\.diagnosis\b|\bpatients?\.diagnosis\b|\bdiagnosisLabel\b|\bpathologyTypes\b|Patolog/;

export function isVendorAdapter(fileName: string, source: string): boolean {
  const base = fileName.replace(/^.*\//, '').replace(/\.[a-z]+$/, '');
  if ((PHI_VENDOR_MODULES as readonly string[]).includes(base)) return true;
  const importa = new RegExp(`(?:from|require\\()\\s*['"][^'"]*(?:${PHI_VENDOR_MODULES.join('|')})['"]`);
  return importa.test(source);
}

/** Linhas (1-based) do arquivo que citam campo clínico; vazio se não for adaptador de vendor. */
export function clinicalHitsInVendorAdapter(fileName: string, source: string): number[] {
  if (!isVendorAdapter(fileName, source)) return [];
  return source
    .split('\n')
    .flatMap((linha, i) => (CLINICAL_INPUT_FIELDS.test(linha) ? [i + 1] : []));
}
