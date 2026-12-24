/** Spec 131 (T302, BO-13): address and radius labels appear once in the admin address card. */
import { describe, it, expect, vi } from 'vitest';
import { render, screen } from '@testing-library/react';

vi.mock('react-i18next', () => ({ useTranslation: () => ({ t: (key: string) => key }) }));

import { WorkerAddressCard } from '../WorkerAddressCard';

const area = { id: 'a1', address: 'Calle W131 123', serviceRadiusKm: 10, lat: -34.6, lng: -58.4 };
const location = { address: 'Calle W131 123', city: null, workZone: null, interestZone: null };

describe('WorkerAddressCard — rótulos sem repetição (BO-13)', () => {
  it('endereço igual ao da localização e raio aparecem uma vez', () => {
    render(<WorkerAddressCard serviceAreas={[area] as never} location={location as never} />);
    expect(screen.getAllByText('admin.workerDetail.address:')).toHaveLength(1);
    expect(screen.getAllByText('admin.workerDetail.serviceRadius:')).toHaveLength(1);
  });

  it('endereço da área diferente da localização continua visível', () => {
    render(<WorkerAddressCard serviceAreas={[{ ...area, address: 'Otra 9' }] as never} location={location as never} />);
    expect(screen.getAllByText('admin.workerDetail.address:')).toHaveLength(2);
  });
});
