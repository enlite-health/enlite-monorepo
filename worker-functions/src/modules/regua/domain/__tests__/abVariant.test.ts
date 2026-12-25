import { abVariant } from '../abVariant';

const W = '11111111-1111-4111-8111-111111111111';
const J = '22222222-2222-4222-8222-222222222222';

describe('abVariant (DF-16)', () => {
  it('é determinística para o mesmo (worker, vaga)', () => {
    const first = abVariant(W, J, null);
    for (let i = 0; i < 1000; i++) expect(abVariant(W, J, null)).toBe(first);
  });
  it('só devolve A ou B fora de urgência', () => {
    expect(['A', 'B']).toContain(abVariant(W, J, 'NORMAL'));
  });
  it('vaga URGENT usa a versão URGENT, fora do A/B', () => {
    expect(abVariant(W, J, 'URGENT')).toBe('URGENT');
  });
  it('divide ~50/50 em 10 000 pares (entre 48 % e 52 %)', () => {
    let a = 0;
    for (let i = 0; i < 10000; i++) if (abVariant(`w-${i}`, `j-${i % 7}`, null) === 'A') a++;
    expect(a).toBeGreaterThanOrEqual(4800);
    expect(a).toBeLessThanOrEqual(5200);
  });
  it('a vaga entra no hash: o mesmo worker cai em A e B conforme a vaga', () => {
    const vs = new Set(Array.from({ length: 20 }, (_, i) => abVariant(W, `vaga-${i}`, null)));
    expect(vs.size).toBe(2);
  });
});
