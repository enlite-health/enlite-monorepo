/**
 * Spec 130 (T205): every token the registration SSOT can emit has a human label in es AND pt-BR,
 * so the missing-fields list never renders a raw token.
 */
import { describe, it, expect } from 'vitest';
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
