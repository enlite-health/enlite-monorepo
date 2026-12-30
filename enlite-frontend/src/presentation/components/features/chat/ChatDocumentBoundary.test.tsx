import { afterEach, describe, expect, it, vi } from 'vitest';
import { cleanup, fireEvent, render, screen } from '@testing-library/react';
import { MemoryRouter, useNavigate } from 'react-router-dom';

const reload = vi.fn();

function Page({ to }: { to: string }) {
  const navigate = useNavigate();
  return <button onClick={() => navigate(to)}>page</button>;
}

/** `documentStartedOnChat` is read at module load, so each case loads the modules again on its own URL. */
async function openDocumentAt(start: string, to: string) {
  window.history.pushState({}, '', start);
  vi.resetModules();
  const { ChatDocumentBoundary } = await import('./ChatDocumentBoundary');
  vi.stubGlobal('location', { pathname: start, reload });
  render(
    <MemoryRouter initialEntries={[start]}>
      <ChatDocumentBoundary>
        <Page to={to} />
      </ChatDocumentBoundary>
    </MemoryRouter>,
  );
  fireEvent.click(screen.getByText('page'));
}

describe('ChatDocumentBoundary', () => {
  afterEach(() => {
    cleanup();
    vi.unstubAllGlobals();
    reload.mockReset();
    window.history.pushState({}, '', '/');
  });

  it.each([
    ['entering the chat', '/admin', '/admin/chat'],
    ['leaving the chat', '/admin/chat', '/admin/patients'],
  ])('%s draws nothing and reloads once', async (_, start, to) => {
    await openDocumentAt(start, to);

    expect(screen.queryByText('page')).toBeNull();
    expect(reload).toHaveBeenCalledTimes(1);
  });

  it.each([
    ['changing conversation', '/admin/chat', '/admin/chat?c=1'],
    ['moving outside the chat', '/admin', '/admin/patients'],
  ])('%s keeps the document', async (_, start, to) => {
    await openDocumentAt(start, to);

    expect(screen.queryByText('page')).not.toBeNull();
    expect(reload).not.toHaveBeenCalled();
  });
});
