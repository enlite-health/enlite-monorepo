import { describe, it, expect, vi } from 'vitest';
import { render, act } from '@testing-library/react';
import { useForm, useWatch } from 'react-hook-form';
import { WorkerEditProfessionalFields } from '../WorkerEditProfessionalFields';

vi.mock('react-i18next', () => ({ useTranslation: () => ({ t: (k: string, opts?: any) => opts?.defaultValue ?? k }) }));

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
});
