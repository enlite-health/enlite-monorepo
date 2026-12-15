import { execFileSync } from 'child_process';
import * as path from 'path';
import { lockQuestionnaireWrite } from '../lockQuestionnaireWrite';

// O literal é montado em partes: este arquivo não pode conter a chave inteira,
// senão o próprio teste mecânico a acharia "fora do helper".
const KEY = 'pq-' + 'load:';

describe('lockQuestionnaireWrite', () => {
  it('chama pg_advisory_xact_lock(hashtext(chave || $1)) com o id da vaga', async () => {
    const query = jest.fn().mockResolvedValue({ rows: [] });
    await lockQuestionnaireWrite({ query } as never, 'jp-123');
    expect(query).toHaveBeenCalledTimes(1);
    const [sql, params] = query.mock.calls[0];
    expect(sql).toContain('pg_advisory_xact_lock(hashtext(');
    expect(sql).toContain(`'${KEY}' || $1`);
    expect(params).toEqual(['jp-123']);
  });

  it('o literal da chave só existe no helper (git grep em worker-functions/src)', () => {
    const root = path.resolve(__dirname, '../../..');
    let out = '';
    try {
      out = execFileSync('git', ['grep', '-lF', KEY, '--', 'src'], {
        cwd: root,
        encoding: 'utf8',
      });
    } catch (e) {
      if ((e as { status?: number }).status !== 1) throw e; // 1 = sem match; resto = falha real
    }
    expect(out.trim().split('\n').filter(Boolean)).toEqual([
      'src/shared/lockQuestionnaireWrite.ts',
    ]);
  });
});
