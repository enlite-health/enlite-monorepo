/**
 * Spec 130 (T205): every token the registration SSOT can emit has a human label in es AND pt-BR,
 * so the missing-fields list never renders a raw token.
 */
import { describe, it, expect } from 'vitest';
import i18next from 'i18next';
import esJson from '@infrastructure/i18n/locales/es.json';
import ptBRJson from '@infrastructure/i18n/locales/pt-BR.json';
import { KNOWN_TOKENS } from '@presentation/utils/incompleteFieldDestinations';

// Tokens emitted by fn_worker_missing_fields (migration 625), measured 2026-12-22.
// `worker_not_found` is intentionally absent: merged worker, the screen does not render the profile then.
const SSOT_TOKENS = [
  'first_name', 'last_name', 'birth_date', 'sex', 'gender', 'document_number', 'knowledge_level',
  'title_certificate', 'profession', 'languages', 'years_experience', 'experience_types',
  'preferred_types', 'preferred_age_range', 'worker_service_areas', 'worker_availability',
  'phone', 'phone_unverified', 'worker_documents',
  'doc_resume_cv', 'doc_identity_document', 'doc_criminal_record', 'doc_at_certificate',
  'unvalidated_resume_cv', 'unvalidated_identity_document', 'unvalidated_criminal_record', 'unvalidated_at_certificate',
];

type Tree = { [k: string]: string | Tree };

function missingLabels(locale: Tree, tokens: string[]): string[] {
  const fields = ((locale.publicVacancy as Tree).incompleteModal as Tree).fields as Tree;
  return tokens.filter((tk) => typeof fields[tk] !== 'string' || !fields[tk]);
}

const ALL = [...new Set([...KNOWN_TOKENS, ...SSOT_TOKENS])];

describe('MissingFieldsList i18n coverage (spec 130)', () => {
  it('covers a non-trivial token set (positive control)', () => {
    expect(ALL.length).toBeGreaterThan(20);
  });

  it('instrument detects an invented token (positive control)', () => {
    expect(missingLabels(esJson as unknown as Tree, ['__nao_existe__'])).toEqual(['__nao_existe__']);
  });

  it.each([['es', esJson], ['pt-BR', ptBRJson]])('every token has a label in %s', (_name, json) => {
    expect(missingLabels(json as unknown as Tree, ALL)).toEqual([]);
  });

  it.each([['es', esJson], ['pt-BR', ptBRJson]])('profile.summary.unknown exists in %s', (_name, json) => {
    expect(typeof (json as unknown as { profile: { summary: { unknown?: string } } }).profile.summary.unknown).toBe('string');
  });
});

/**
 * Spec 131 (T010, F05/BO-03): the name a pending item has on the home list is the name the field has on the form,
 * in es AND pt-BR (resolved through i18next, so a nested `$t(...)` counts). Value = i18n key of the form label.
 */
const FORM_LABEL_KEY: Record<string, string> = {
  first_name: 'workerRegistration.generalInfo.firstName',
  last_name: 'workerRegistration.generalInfo.lastName',
  sex: 'workerRegistration.generalInfo.sex',
  gender: 'workerRegistration.generalInfo.gender',
  birth_date: 'workerRegistration.generalInfo.birthDate',
  phone: 'workerRegistration.generalInfo.phone',
  languages: 'workerRegistration.generalInfo.languages',
  profession: 'workerRegistration.generalInfo.profession',
  knowledge_level: 'workerRegistration.generalInfo.knowledgeLevel',
  title_certificate: 'workerRegistration.generalInfo.professionalLicense',
  years_experience: 'workerRegistration.generalInfo.yearsExperience',
  experience_types: 'workerRegistration.generalInfo.experienceTypes',
  preferred_types: 'workerRegistration.generalInfo.preferredTypes',
  preferred_age_range: 'workerRegistration.generalInfo.preferredAgeRange',
  // The address and availability steps have no field label of their own: the name is the tab the person lands on.
  worker_service_areas: 'profile.tabs.address',
  worker_availability: 'profile.tabs.availability',
  worker_documents: 'profile.tabs.documents',
  doc_resume_cv: 'documentTypes.resume_cv',
  doc_identity_document: 'documentTypes.identity_document',
  doc_criminal_record: 'documentTypes.criminal_record',
  doc_at_certificate: 'documentTypes.at_certificate',
};
// Same field as another token, with a qualifier on top (strict mode): the list label must START with the form label.
const FORM_LABEL_PREFIX_KEY: Record<string, string> = {
  phone_unverified: 'workerRegistration.generalInfo.phone',
  unvalidated_resume_cv: 'documentTypes.resume_cv',
  unvalidated_identity_document: 'documentTypes.identity_document',
  unvalidated_criminal_record: 'documentTypes.criminal_record',
  unvalidated_at_certificate: 'documentTypes.at_certificate',
};
// The form shows a literal (not an i18n key) for this one: GeneralInfoFormFields.tsx label="CUIL/CUIT".
const FORM_LABEL_LITERAL: Record<string, string> = { document_number: 'CUIL/CUIT' };
// No form field exists for it (the point is derived from the address): the label is fixed by the spec (defeitos.md, BO-03).
const SPEC_LABEL: Record<string, Record<'es' | 'pt-BR', string>> = {
  worker_service_area_unlocated: { es: 'Dirección sin ubicar', 'pt-BR': 'Endereço sem localização' },
};

function labelProblems(lng: 'es' | 'pt-BR', json: unknown, tokens: string[]): string[] {
  const inst = i18next.createInstance();
  inst.init({
    lng, fallbackLng: false, initImmediate: false, interpolation: { escapeValue: false },
    resources: { [lng]: { translation: json as Record<string, unknown> } },
  });
  const problems: string[] = [];
  for (const token of tokens) {
    const listLabel = inst.t(`publicVacancy.incompleteModal.fields.${token}`);
    if (token in FORM_LABEL_KEY) {
      const form = inst.t(FORM_LABEL_KEY[token]);
      if (listLabel !== form) problems.push(`${lng} ${token}: list "${listLabel}" != form "${form}"`);
    } else if (token in FORM_LABEL_PREFIX_KEY) {
      const form = inst.t(FORM_LABEL_PREFIX_KEY[token]);
      if (!listLabel.startsWith(form)) problems.push(`${lng} ${token}: list "${listLabel}" does not start with form "${form}"`);
    } else if (token in FORM_LABEL_LITERAL) {
      if (listLabel !== FORM_LABEL_LITERAL[token]) problems.push(`${lng} ${token}: list "${listLabel}" != form "${FORM_LABEL_LITERAL[token]}"`);
    } else if (token in SPEC_LABEL) {
      if (listLabel !== SPEC_LABEL[token][lng]) problems.push(`${lng} ${token}: list "${listLabel}" != spec "${SPEC_LABEL[token][lng]}"`);
    } else {
      problems.push(`${lng} ${token}: no form-label rule in this test (add one)`);
    }
  }
  return problems;
}

describe('MissingFieldsList i18n — spec 131 (F05, BO-03)', () => {
  it('control: every KNOWN_TOKENS token has a form-label rule, and the instrument detects a mismatch', () => {
    const ruled = new Set([...Object.keys(FORM_LABEL_KEY), ...Object.keys(FORM_LABEL_PREFIX_KEY), ...Object.keys(FORM_LABEL_LITERAL), ...Object.keys(SPEC_LABEL)]);
    expect(KNOWN_TOKENS.filter((tk) => !ruled.has(tk))).toEqual([]);
    const broken = { ...(esJson as object), publicVacancy: { incompleteModal: { fields: { first_name: 'X' } } } };
    expect(labelProblems('es', { ...(esJson as object), ...broken }, ['first_name'])).toHaveLength(1);
  });

  it('(6) F05: for every KNOWN_TOKENS token, the list label equals the form label (es and pt-BR)', () => {
    expect([
      ...labelProblems('es', esJson, KNOWN_TOKENS),
      ...labelProblems('pt-BR', ptBRJson, KNOWN_TOKENS),
    ]).toEqual([]);
  });

  it('(7) BO-03: worker_service_area_unlocated has a label in both namespaces, es and pt-BR', () => {
    const token = 'worker_service_area_unlocated';
    const lookups: Array<[string, Tree]> = [
      ['es admin.blockedAttempts.missingField', ((esJson as unknown as Tree).admin as Tree).blockedAttempts as Tree],
      ['pt-BR admin.blockedAttempts.missingField', ((ptBRJson as unknown as Tree).admin as Tree).blockedAttempts as Tree],
    ];
    const missing = lookups
      .filter(([, blocked]) => typeof (blocked.missingField as Tree)[token] !== 'string' || !(blocked.missingField as Tree)[token])
      .map(([name]) => name);
    for (const [name, json] of [['es', esJson], ['pt-BR', ptBRJson]] as const) {
      const fields = (((json as unknown as Tree).publicVacancy as Tree).incompleteModal as Tree).fields as Tree;
      if (typeof fields[token] !== 'string' || !fields[token]) missing.push(`${name} publicVacancy.incompleteModal.fields`);
    }
    expect(missing).toEqual([]);
  });
});
