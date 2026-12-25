import { useEffect } from 'react';
import { useLocation } from 'react-router-dom';
import { consumeRootEntry } from '@infrastructure/navigation/rootEntry';
import { isRootEntryFlowPath } from '@presentation/utils/rootEntryFlow';

/**
 * A marca de entrada pela raiz (spec 120) só vive enquanto a visitante está em `/` ou no fluxo de login. Se a navegação sai
 * para outro lugar (ex.: staff → /admin depois do login) sem que `RoleBasedHome` tenha decidido, a marca ficaria armada e um
 * clique posterior no logo (`/`) redirecionaria como se fosse entrada. Aqui ela é desarmada.
 */
export function RootEntryGuard() {
  const { pathname } = useLocation();
  useEffect(() => {
    if (!isRootEntryFlowPath(pathname)) consumeRootEntry();
  }, [pathname]);
  return null;
}
