/**
 * Spec 119 CA-10 (DF-10) — `worker_response` ("no puedo ir a ESTE encuadre") NAO e `interview_response` (desistencia da vaga).
 * Morre se o funil passar a ler `worker_response` (WITHDREW, aceito/recusado ou REPLIED).
 */
const mockFetchRawRows = jest.fn();
const mockFetchBlockedRawRows = jest.fn().mockResolvedValue([]);
const mockPoolQuery = jest.fn().mockResolvedValue({ rows: [] });

jest.mock('../../infrastructure/FunnelTableRepository', () => ({
  ...jest.requireActual('../../infrastructure/FunnelTableRepository'),
  FunnelTableRepository: jest.fn().mockImplementation(() => ({
    fetchRawRows: mockFetchRawRows,
    fetchBlockedRawRows: mockFetchBlockedRawRows,
  })),
}));
jest.mock('@shared/security/KMSEncryptionService', () => ({
  KMSEncryptionService: jest.fn().mockImplementation(() => ({ decrypt: jest.fn().mockResolvedValue('Ficticio') })),
}));

import { GetFunnelTableUseCase } from '../GetFunnelTableUseCase';

function linha(id: string, stage: string, apto: boolean | null | undefined) {
  return {
    id, worker_id: `w-${id}`, first_name_encrypted: 'encrypted:a', last_name_encrypted: 'encrypted:b', worker_raw_name: null,
    email: null, phone: null, profile_photo_url_encrypted: null, invited_at: '2026-08-01T10:00:00Z',
    funnel_stage: stage, interview_response: null, wbdl_dispatched_at: null, wbdl_delivery_status: null, wbdl_status: null,
    worker_status: 'REGISTERED', contact_notes_count: 0, self_applied_at: null, source: 'talentum',
    messaged_at: '2026-08-01T10:00:00Z', is_blocked: false, distance_km: null,
    ...(apto === undefined ? {} : { worker_apto: apto }),
  };
}

describe('GetFunnelTableUseCase — worker_response do encuadre nao e desistencia (CA-10)', () => {
  beforeEach(() => {
    jest.clearAllMocks();
    mockFetchBlockedRawRows.mockResolvedValue([]);
  });

  it('worker_response=declined com interview_response NULL: nao cai em WITHDREW, nao vira REPLIED, accepted segue null', async () => {
    mockFetchRawRows.mockResolvedValue([{ ...linha('d1', 'QUALIFIED', true), worker_response: 'declined' }]);
    const { rows, counts } = await new GetFunnelTableUseCase().execute('jp-1', 'ALL');
    expect(counts.WITHDREW).toBe(0);
    expect(rows[0].whatsappStatus).not.toBe('REPLIED');
    expect(rows[0].accepted).toBeNull();
  });

  it('controle: interview_response=declined continua WITHDREW e REPLIED (o teste enxerga o conceito legado)', async () => {
    mockFetchRawRows.mockResolvedValue([{ ...linha('d2', 'QUALIFIED', true), interview_response: 'declined' }]);
    const { rows, counts } = await new GetFunnelTableUseCase().execute('jp-1', 'ALL');
    expect(counts.WITHDREW).toBe(1);
    expect(rows[0].whatsappStatus).toBe('REPLIED');
  });
});
