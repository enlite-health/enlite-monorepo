import { useEffect, type ReactNode } from 'react';
import { useLocation } from 'react-router-dom';
import { documentStartedOnChat, isChatPath } from '../../../../infrastructure/navigation/chatDocument';

/**
 * Entering or leaving the chat becomes a document load. The URL has already changed, so reloading
 * adds no history entry. Nothing is drawn meanwhile: the chat never renders in a document without its
 * policy. Changing conversation only changes the query and keeps the document.
 */
export function ChatDocumentBoundary({ children }: { children: ReactNode }) {
  const { pathname } = useLocation();
  const wrongDocument = isChatPath(pathname) !== documentStartedOnChat;

  useEffect(() => {
    if (wrongDocument) window.location.reload();
  }, [wrongDocument]);

  return wrongDocument ? null : <>{children}</>;
}
