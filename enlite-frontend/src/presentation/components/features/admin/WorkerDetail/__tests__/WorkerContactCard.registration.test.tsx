/**
 * Spec 131 (T014, BO-01/BO-02/BO-13): the registration badge of the admin worker sheet follows
 * the single completeness rule (`status === REGISTERED` AND `missingFields` empty), lists what is
 * missing and sits on the same row as "Estado". Real ES translations (not key echo).
 */
import { describe, it, expect, vi } from 'vitest';
import { render, screen } from '@testing-library/react';
import es from '@infrastructure/i18n/locales/es.json';

function t(key: string, opts?: { defaultValue?: string }): string {
  let current: unknown = es;
  for (const part of key.split('.')) current = (current as Record<string, unknown> | undefined)?.[part];
  return typeof current === 'string' ? current : (opts?.defaultValue ?? key);
}

vi.mock('react-i18next', () => ({ useTranslation: () => ({ t }) }));

import { WorkerContactCard } from '../WorkerContactCard';

const base = {
  status: 'REGISTERED',
  firstName: 'W131',
  lastName: 'QA Registro',
  email: 'w131.qa.registro@example.test',
  phone: '+5491100000131',
  whatsappPhone: null,
  profilePhotoUrl: null,
  documentType: null,
  documentNumber: null,
  platform: 'enlite_app',
  dataSources: [] as string[],
  createdAt: '2026-01-10T00:00:00Z',
  updatedAt: '2026-03-20T00:00:00Z',
};

// `missingFields` arrives with T302; passed through a spread so this file compiles before and after it.
const withMissing = (missingFields: string[] | null) => ({ ...base, missingFields });

const COMPLETE = 'Registro completo';
const PENDING = 'Registro con pendientes';
const UNVERIFIED = 'No se pudo verificar';

describe('WorkerContactCard — selo de registro (spec 131 BO-01/02/13)', () => {
  it('controle: REGISTERED com missingFields=[] mostra o selo verde "Registro completo"', () => {
    render(<WorkerContactCard {...withMissing([])} />);
    expect(screen.getByText(COMPLETE)).toBeInTheDocument();
    expect(screen.queryByText(PENDING)).not.toBeInTheDocument();
    expect(screen.queryByText(UNVERIFIED)).not.toBeInTheDocument();
  });

  it('(1) REGISTERED com pendência não mostra "Registro completo"', () => {
    render(<WorkerContactCard {...withMissing(['worker_service_area_unlocated'])} />);
    expect(screen.queryByText(COMPLETE)).not.toBeInTheDocument();
  });

  it('(2) REGISTERED com pendência mostra o selo âmbar "Registro con pendientes"', () => {
    render(<WorkerContactCard {...withMissing(['worker_service_area_unlocated'])} />);
    const badge = screen.getByText(PENDING).closest('[class*="bg-"]');
    expect(badge).not.toBeNull();
    expect(badge!.className).toMatch(/amber|yellow|wait/);
    expect(badge!.className).not.toMatch(/turquoise|green/);
  });

  it('(3) lista o rótulo de cada pendência (não "—")', () => {
    render(<WorkerContactCard {...withMissing(['worker_documents', 'worker_service_area_unlocated'])} />);
    expect(screen.getByText('Documentos')).toBeInTheDocument();
    expect(screen.getByText('Dirección sin ubicar')).toBeInTheDocument();
  });

  it('(4) missingFields=null: "No se pudo verificar" e nenhum selo verde', () => {
    render(<WorkerContactCard {...withMissing(null)} />);
    expect(screen.getByText(UNVERIFIED)).toBeInTheDocument();
    expect(screen.queryByText(COMPLETE)).not.toBeInTheDocument();
  });

  it('(5) o selo fica na mesma linha de "Estado", sem "Estado: —"', () => {
    render(<WorkerContactCard {...withMissing(['worker_service_area_unlocated'])} />);
    const row = screen.getByText('Estado:').parentElement!;
    expect(row).toHaveTextContent(PENDING);
    expect(row.textContent).not.toContain('—');
  });
});
