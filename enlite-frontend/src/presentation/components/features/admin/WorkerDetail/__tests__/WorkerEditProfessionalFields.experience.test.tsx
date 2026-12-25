import { describe, it, expect, vi } from 'vitest';
import { render, act, screen } from '@testing-library/react';
import { useForm, useWatch } from 'react-hook-form';
import es from '@infrastructure/i18n/locales/es.json';
import { WorkerEditProfessionalFields } from '../WorkerEditProfessionalFields';

// Real es.json first, then the call's defaultValue, then the key.
vi.mock('react-i18next', () => ({
  useTranslation: () => ({
    t: (k: string, opts?: any) => {
      const v = k.split('.').reduce<any>((o, p) => o?.[p], es);
      return typeof v === 'string' ? v : (opts?.defaultValue ?? k);
    },
  }),
}));

// Capture the options each Combobox receives, keyed by its id.
const seen: Record<string, { options: { value: string }[]; onChange: (v: string[]) => void }> = {};
vi.mock('@presentation/components/atoms/Combobox', () => ({
  Combobox: (p: any) => {
    seen[p.id] = { options: p.options, onChange: p.onChange };
    return <div data-testid={p.id} />;
  },
}));

function Harness({ onValues }: { onValues: (v: string[]) => void }) {
  const { control, register } = useForm<any>({ defaultValues: { experienceTypes: ['adicciones'], preferredTypes: [] } });
  onValues(useWatch({ control, name: 'experienceTypes' }));
  return <WorkerEditProfessionalFields control={control} register={register} />;
}

describe('WorkerEditProfessionalFields — no-experience option', () => {
  it('offers sin_experiencia only on the experience field, not on preferences', () => {
    render(<Harness onValues={() => {}} />);
    expect(seen['we-experienceTypes'].options.map((o) => o.value)).toContain('sin_experiencia');
    expect(seen['we-preferredTypes'].options.map((o) => o.value)).not.toContain('sin_experiencia');
  });

  it('picking sin_experiencia clears the other experience types', () => {
    let current: string[] = [];
    render(<Harness onValues={(v) => { current = v; }} />);
    act(() => { seen['we-experienceTypes'].onChange(['adicciones', 'sin_experiencia']); });
    expect(current).toEqual(['sin_experiencia']);
  });

  // Spec 131 F11/BO-06: same supporting text as the app field.
  it('experience field shows the hint that "Sin experiencia previa" replaces the others', () => {
    render(<Harness onValues={() => {}} />);
    expect(screen.getByText(/reemplaza las demás/i)).toBeInTheDocument();
  });
});
