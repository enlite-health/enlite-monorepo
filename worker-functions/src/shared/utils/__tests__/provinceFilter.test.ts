/**
 * Filtro/dropdown de PROVINCIA em /admin/workers: o dropdown mostra UMA opção por
 * província e o filtro devolve todos os workers que essa opção contou.
 * Medido em prd (02/12): "Buenos Aires" e "Provincia de Buenos Aires" apareciam
 * como opções separadas, e escolher uma não trazia os workers gravados na outra.
 */
import {
  canonicalProvinceOption,
  resolveProvinceFilter,
} from '../normalizeLocationValue';

describe('canonicalProvinceOption — uma opção por província', () => {
  it('"Buenos Aires" cru de uma localidade vira Provincia de Buenos Aires', () => {
    expect(canonicalProvinceOption('Buenos Aires', 'Lanús')).toBe('Provincia de Buenos Aires');
    expect(canonicalProvinceOption('Buenos Aires', null)).toBe('Provincia de Buenos Aires');
  });

  it('"Buenos Aires" cru com city="Buenos Aires" é a CABA', () => {
    expect(canonicalProvinceOption('Buenos Aires', 'Buenos Aires')).toBe('CABA');
  });

  it('grafias da PBA, da CABA e "<X> Province" colapsam', () => {
    expect(canonicalProvinceOption('Provincia de Buenos Aires', 'Lanús')).toBe('Provincia de Buenos Aires');
    expect(canonicalProvinceOption('Buenos Aires Province', 'Lanús')).toBe('Provincia de Buenos Aires');
    expect(canonicalProvinceOption('Ciudad Autónoma de Buenos Aires', 'Palermo')).toBe('CABA');
    expect(canonicalProvinceOption('Córdoba Province', 'Villa Carlos Paz')).toBe('Córdoba');
    expect(canonicalProvinceOption('Córdoba', null)).toBe('Córdoba');
  });

  it('lixo/vazio não vira opção', () => {
    expect(canonicalProvinceOption('AEJ', null)).toBeNull();
    expect(canonicalProvinceOption('  ', null)).toBeNull();
    expect(canonicalProvinceOption(null, null)).toBeNull();
  });
});

describe('resolveProvinceFilter — expande a opção em todas as grafias', () => {
  it('PBA: canônica, alias "Buenos Aires" e "Buenos Aires Province" dão o MESMO match', () => {
    const canon = resolveProvinceFilter('Provincia de Buenos Aires');
    expect(canon.exactKeys).toEqual(['provincia de buenos aires', 'buenos aires province']);
    expect(canon.bareBuenosAires).toBe('pba');
    expect(resolveProvinceFilter('Buenos Aires')).toEqual(canon);
    expect(resolveProvinceFilter('Buenos Aires Province')).toEqual(canon);
  });

  it('CABA: aliases da CABA + par state/city "Buenos Aires"', () => {
    const m = resolveProvinceFilter('CABA');
    expect(m.exactKeys).toEqual(expect.arrayContaining(['caba', 'capital federal', 'ciudad autónoma de buenos aires']));
    expect(m.bareBuenosAires).toBe('caba');
    expect(resolveProvinceFilter('Ciudad Autónoma de Buenos Aires')).toEqual(m);
  });

  it('outra província: valor + variante inglesa, sem desambiguação', () => {
    expect(resolveProvinceFilter('Córdoba')).toEqual({
      exactKeys: ['córdoba', 'córdoba province'],
      containsPatterns: [],
    });
    expect(resolveProvinceFilter('Córdoba Province').exactKeys).toEqual(['córdoba', 'córdoba province']);
  });

  it('vazio → match vazio', () => {
    expect(resolveProvinceFilter('  ')).toEqual({ exactKeys: [], containsPatterns: [] });
    expect(resolveProvinceFilter(null)).toEqual({ exactKeys: [], containsPatterns: [] });
  });
});
