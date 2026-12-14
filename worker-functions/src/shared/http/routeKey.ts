/**
 * Chave estável de uma rota: `MÉTODO caminho-registrado`. Única definição — o deny-when-undeclared (identity) e a
 * normalização do Parallel Run (shared) usam a mesma; mora em shared/ porque shared/ não pode importar de modules/.
 */
export const routeKey = (method: string, path: string): string => `${method.toUpperCase()} ${path}`;
