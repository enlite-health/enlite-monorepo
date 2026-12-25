/**
 * R-2 (PHI PR-A, T211): arquivo que importa um módulo-vendor (`phiVendors.ts`) não cita campo clínico de
 * entrada. Prova com 3 lados: a árvore está limpa, a fixture ruim é reprovada e a limpa passa (sem o
 * segundo lado, um padrão quebrado passaria em tudo).
 */
import * as fs from 'fs';
import * as path from 'path';
import { clinicalHitsInVendorAdapter, isVendorAdapter } from './phiVendors';

const SRC = path.resolve(__dirname, '../..');
const fixture = (n: string) => fs.readFileSync(path.join(__dirname, 'fixtures', n), 'utf8');

function listar(dir: string): string[] {
  return fs.readdirSync(dir, { withFileTypes: true }).flatMap((e) => {
    const p = path.join(dir, e.name);
    if (e.isDirectory()) return e.name === '__tests__' || e.name === 'node_modules' ? [] : listar(p);
    return /\.ts$/.test(e.name) && !/\.test\.ts$/.test(e.name) ? [p] : [];
  });
}

describe('arquitetura: sem campo clínico em adaptador de vendor (R-2, R-6)', () => {
  const arquivos = listar(SRC).map((f) => ({ f, src: fs.readFileSync(f, 'utf8') }));
  const adaptadores = arquivos.filter(({ f, src }) => isVendorAdapter(f, src));

  it('controle: a varredura acha os adaptadores de vendor (contagem > 0)', () => {
    expect(adaptadores.length).toBeGreaterThan(5); // 6 após a remoção do vendor Talentum (era >10)
    expect(adaptadores.map(({ f }) => path.basename(f))).toEqual(
      expect.arrayContaining(['TalentumDescriptionService.ts', 'GeminiVacancyParserService.ts']),
    );
  });

  it('nenhum adaptador de vendor em src cita campo clínico de entrada', () => {
    const achados = adaptadores.flatMap(({ f, src }) =>
      clinicalHitsInVendorAdapter(f, src).map((l) => `${path.relative(SRC, f)}:${l}`),
    );
    expect(achados).toEqual([]);
  });

  it('fixture ruim é reprovada (p.diagnosis e Patologías)', () => {
    expect(clinicalHitsInVendorAdapter('ruim.ts', fixture('vendor-adapter-ruim.txt'))).toEqual([3, 4]);
  });

  it('fixture limpa passa', () => {
    expect(clinicalHitsInVendorAdapter('limpo.ts', fixture('vendor-adapter-limpo.txt'))).toEqual([]);
  });
});
