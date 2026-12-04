import { buildListVacanciesQuery } from '../vacancyListHelpers';

/** Spec 113: `?case=616#01` acha a vaga pelo código do caso, por IGUALDADE — o "Crear evento" da lista de enquadres depende disso. */
const build = (filters: Record<string, unknown>) =>
  buildListVacanciesQuery({ countries: ['AR'], limit: '20', offset: '0', ...filters } as never);

describe('buildListVacanciesQuery — filtro `caseCode` (spec 113)', () => {
  it('616#01 → número do caso do paciente E posição, por igualdade (nunca ILIKE)', () => {
    const q = build({ caseCode: '616#01' });
    expect(q.baseQuery).toContain('AND p.case_number = $1 AND jp.case_ordinal = $2');
    expect(q.params.slice(0, 2)).toEqual([616, 1]);
    expect(q.baseQuery).not.toMatch(/case_number::TEXT ILIKE/);
  });

  it('EN1234#01 tira o prefixo de exibição; 616 sem posição filtra só o número', () => {
    expect(build({ caseCode: 'EN1234#01' }).params.slice(0, 2)).toEqual([1234, 1]);
    const q = build({ caseCode: '616' });
    expect(q.baseQuery).toContain('AND p.case_number = $1');
    expect(q.baseQuery).not.toContain('jp.case_ordinal = $');
    expect(q.params[0]).toBe(616);
  });

  it('texto sem número de caso não vira "sem filtro": devolve 0 linhas', () => {
    const q = build({ caseCode: 'abc' });
    expect(q.baseQuery).toContain(' AND FALSE');
  });

  it('junto com `search` os parâmetros não colidem; sem `caseCode` o SQL é o de antes', () => {
    const q = build({ search: 'x', caseCode: '616#01' });
    expect(q.params.slice(0, 3)).toEqual(['%x%', 616, 1]);
    expect(q.baseQuery).toContain('p.case_number = $2 AND jp.case_ordinal = $3');
    expect(build({ search: 'x' }).baseQuery).toBe(build({ search: 'x', caseCode: '' }).baseQuery);
  });
});
