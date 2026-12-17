/**
 * O que o PUT /vacancies/:id faz com a descrição pública quando o horário muda. Gemini é dublê.
 */
import { propagateVacancyEdit } from '../propagateVacancyEdit';

const ID = 'v-1';
function deps(gen = jest.fn(async () => ({ description: 'nova' }))) {
  return { gen, d: { describer: { generateDescription: gen } } as never };
}
const base = { vacancyId: ID, published: true, scheduleChanged: false };

describe('propagateVacancyEdit', () => {
  beforeEach(() => { jest.spyOn(console, 'error').mockImplementation(); });
  afterEach(() => jest.restoreAllMocks());

  it('rascunho: nada é chamado, resultado null', async () => {
    const x = deps();
    await expect(propagateVacancyEdit({ ...base, published: false, scheduleChanged: true }, x.d)).resolves.toBeNull();
    expect(x.gen).not.toHaveBeenCalled();
  });

  it('horário alterado em vaga publicada: regera a descrição 1x e devolve OK', async () => {
    const x = deps();
    await expect(propagateVacancyEdit({ ...base, scheduleChanged: true }, x.d)).resolves.toEqual({ status: 'OK' });
    expect(x.gen).toHaveBeenCalledTimes(1);
    expect(x.gen).toHaveBeenCalledWith(ID, undefined);
  });

  it('sem mudança de horário: null e não regera', async () => {
    const x = deps();
    await expect(propagateVacancyEdit(base, x.d)).resolves.toBeNull();
    expect(x.gen).not.toHaveBeenCalled();
  });

  it('Gemini falha: FAILED com mensagem (nunca silencioso, nunca lança)', async () => {
    const x = deps(jest.fn(async () => { throw new Error('quota'); }));
    const r = await propagateVacancyEdit({ ...base, scheduleChanged: true }, x.d);
    expect(r?.status).toBe('FAILED');
    expect(r?.message).toContain('quota');
  });
});
