/**
 * Dono único de "participação ativa no enquadre" (spec 119 DF-6): `released_at IS NULL` (COMMENT da migration 518).
 * `status='open'` fica implicado, porque cancelar e encerrar liberam todas as participações no mesmo fluxo.
 * Rota do app e subselect do card do funil chamam ESTE helper; copiar o predicado é defeito.
 */
export function activeEnquadreParticipationSql(alias = 'ep'): string {
  if (!/^[a-z_][a-z0-9_]*$/i.test(alias)) throw new Error('alias de tabela invalido');
  return `${alias}.released_at IS NULL`;
}
