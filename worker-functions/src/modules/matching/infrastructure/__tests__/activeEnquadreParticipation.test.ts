import { activeEnquadreParticipationSql } from '../activeEnquadreParticipation';

describe('activeEnquadreParticipationSql', () => {
  it('ativa = released_at IS NULL no alias dado', () => {
    expect(activeEnquadreParticipationSql('ep')).toBe('ep.released_at IS NULL');
    expect(activeEnquadreParticipationSql('p')).toBe('p.released_at IS NULL');
  });

  it('alias padrao e ep', () => {
    expect(activeEnquadreParticipationSql()).toBe('ep.released_at IS NULL');
  });

  it('participacao liberada fica fora: predicado nunca aceita released_at preenchido', () => {
    expect(activeEnquadreParticipationSql('ep')).not.toMatch(/IS NOT NULL/);
  });

  it('rejeita alias com injecao', () => {
    expect(() => activeEnquadreParticipationSql('ep; DROP TABLE x')).toThrow();
  });
});
