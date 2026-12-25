import { amostraDaVariavel } from '../templateSamples';
import { TEMPLATES } from '../../../regua/infrastructure/templates/reguaTemplateCatalog';

// SUP-40: a Meta exige valor de exemplo REALISTA por variável; a amostra era o próprio nome (`nome`, `hora_1`).
describe('amostraDaVariavel', () => {
  it.each([
    ['nome', 'pt_BR', 'María'],
    ['data_inicio', 'pt_BR', '12/03'],
    ['data_2', 'es_AR', '13/03'],
    ['hora', 'es_AR', '14:00'],
    ['codigo_vaga', 'pt_BR', '12-3'],
    ['localidade', 'es_AR', 'Palermo'],
    ['n_vagas', 'pt_BR', '2'],
    ['minutos', 'pt_BR', '30'],
    ['link_vaga', 'pt_BR', 'https://enlite.health/vaga/12-3'],
  ])('%s (%s) → %s', (nome, lang, esperado) => {
    expect(amostraDaVariavel(nome, lang)).toBe(esperado);
  });

  it('dia_n sai no idioma: martes (es) / terça (pt), aceitando hífen ou underscore', () => {
    expect(amostraDaVariavel('dia_1', 'es_AR')).toBe('martes');
    expect(amostraDaVariavel('dia_1', 'es-AR')).toBe('martes');
    expect(amostraDaVariavel('dia_1', 'pt_BR')).toBe('terça');
  });

  it('variável desconhecida → undefined (nunca string vazia nem o nome)', () => {
    expect(amostraDaVariavel('variavel_inventada', 'pt_BR')).toBeUndefined();
  });

  it('toda variável do catálogo da régua tem amostra nos dois idiomas, diferente do próprio nome', () => {
    const nomes = [...new Set(TEMPLATES.flatMap((t) => (t.medium === 'WHATSAPP' ? t.vars : [])))];
    expect(nomes.length).toBeGreaterThan(20);
    for (const lang of ['pt_BR', 'es_AR']) {
      const ruins = nomes.filter((n) => { const a = amostraDaVariavel(n, lang); return !a?.trim() || a === n; });
      expect(ruins).toEqual([]);
    }
  });
});
