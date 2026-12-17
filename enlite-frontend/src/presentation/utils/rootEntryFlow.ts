import { WORKER_ACCOUNT_CHECK_ROUTE } from './workerInitOutcome';

// Telas pelas quais a visitante passa entre o link da raiz e a decisão (login, cadastro, verificação de conta).
const LOGIN_FLOW_PATHS = new Set(['/', '/login', '/register', '/complete-whatsapp', '/forgot-password', WORKER_ACCOUNT_CHECK_ROUTE]);

export const isRootEntryFlowPath = (pathname: string): boolean => LOGIN_FLOW_PATHS.has(pathname) || pathname.startsWith('/auth/');
