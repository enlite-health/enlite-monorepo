import { describe, it, expect, vi } from 'vitest';
import { resolveRootEntryDestination, DOCUMENTS_DESTINATION } from './resolveRootEntryDestination';

const isDoc = (t: string) => t.startsWith('doc_');
const make = (missing: string[] | null, open: string | null = null) => ({
  getMissingFields: vi.fn().mockResolvedValue(missing),
  getOpenJobPostingId: vi.fn().mockResolvedValue(open),
  isDocumentToken: isDoc,
});

describe('resolveRootEntryDestination', () => {
  it('SÓ documentos pendentes → documentos, sem consultar o questionário', async () => {
    const deps = make(['doc_criminal_record'], 'job-1');
    expect(await resolveRootEntryDestination(deps)).toBe(DOCUMENTS_DESTINATION);
    expect(deps.getOpenJobPostingId).not.toHaveBeenCalled();
  });
  // 131 F07: pendência mista (dado + documento) não desvia para Documentos — a home lista tudo.
  it('pendência mista (dado + documento) → home (null), não Documentos', async () => {
    expect(await resolveRootEntryDestination(make(['first_name', 'doc_criminal_record'], null))).toBeNull();
  });
  it('sem documento pendente + questionário aberto → chat da vaga (id codificado)', async () => {
    expect(await resolveRootEntryDestination(make(['phone'], 'a/b'))).toBe('/vacantes/a%2Fb/prescreening');
  });
  it('nada → null; completude desconhecida → null sem consultar a vaga', async () => {
    expect(await resolveRootEntryDestination(make([], null))).toBeNull();
    const deps = make(null, 'job-1');
    expect(await resolveRootEntryDestination(deps)).toBeNull();
    expect(deps.getOpenJobPostingId).not.toHaveBeenCalled();
  });
  it('falha em qualquer chamada → null', async () => {
    const deps = make([], 'job-1');
    deps.getOpenJobPostingId.mockRejectedValue(new Error('x'));
    expect(await resolveRootEntryDestination(deps)).toBeNull();
    const d2 = make([]);
    d2.getMissingFields.mockRejectedValue(new Error('x'));
    expect(await resolveRootEntryDestination(d2)).toBeNull();
  });
});
