/**
 * Spec 134: the chat lives in its own document, so the Content Security Policy that nginx.conf sends
 * for /admin/chat applies to it and no session recorder is loaded there. Case and trailing slash are
 * ignored because the router ignores them too.
 */
export const isChatPath = (pathname: string): boolean => /^\/admin\/chat\/*$/i.test(pathname);

/** Read once, when the bundle loads: was this document served for the chat? */
export const documentStartedOnChat = isChatPath(window.location.pathname);
