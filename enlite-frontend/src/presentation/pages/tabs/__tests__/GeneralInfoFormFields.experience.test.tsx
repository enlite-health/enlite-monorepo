/**
 * Spec 130 F3: the experience combobox has the exclusive "no prior experience"
 * option; the preferences combobox must not have it.
 */
import { describe, it, expect, vi, beforeEach } from 'vitest';
import { render, screen, within, fireEvent } from '@testing-library/react';
import { useForm } from 'react-hook-form';
import es from '@infrastructure/i18n/locales/es.json';
import ptBR from '@infrastructure/i18n/locales/pt-BR.json';
import { GeneralInfoFormFields } from '../GeneralInfoFormFields';

const NO_EXP_ES = 'Sin experiencia previa';
const KEY = 'noPriorExperience';

// Resolves keys from the real locale files; `locale.current` switches es / pt-BR per test.
const locale = vi.hoisted(() => ({ current: 'es' as 'es' | 'pt' }));
vi.mock('react-i18next', async (importOriginal) => {
  const actual = await importOriginal<typeof import('react-i18next')>();
  const resolve = (key: string) =>
    key.split('.').reduce<any>((o, k) => o?.[k], locale.current === 'pt' ? ptBR : es);
  return {
    ...actual,
    useTranslation: () => ({
      t: (key: string, def?: unknown) => {
        const v = resolve(key);
        return typeof v === 'string' ? v : (typeof def === 'string' ? def : key);
      },
      i18n: { language: locale.current === 'pt' ? 'pt-BR' : 'es', changeLanguage: vi.fn() },
    }),
  };
});
vi.mock('@presentation/components/shared/PhoneInputIntl', () => ({ PhoneInputIntl: () => null }));

function Harness({ initial }: { initial: string[] }) {
  const form = useForm<any>({ defaultValues: { experienceTypes: initial, preferredTypes: [], languages: [], preferredAgeRange: [], sex: "", gender: "", profession: "", knowledgeLevel: "", yearsExperience: "" } });
  return (
    <GeneralInfoFormFields form={form} isFieldReadonly={() => false} triggerSave={vi.fn()} profilePhotoElement={null} />
  );
}

function open(testId: string): HTMLElement {
  const trigger = screen.getByTestId(testId);
  if (trigger.getAttribute('aria-expanded') !== 'true') fireEvent.click(trigger);
  return trigger.parentElement!.querySelector('ul[role="listbox"]') as HTMLElement;
}

function pick(listbox: HTMLElement, name: string) {
  fireEvent.click(within(listbox).getByRole('option', { name }).querySelector('button')!);
}

const checked = (listbox: HTMLElement) =>
  within(listbox).getAllByRole('option').filter((o) => o.getAttribute('aria-selected') === 'true').map((o) => o.getAttribute('data-value'));

describe('GeneralInfoFormFields — no prior experience option', () => {
  beforeEach(() => { locale.current = 'es'; });

  it('experience combobox has the option; preferences combobox does not', () => {
    render(<Harness initial={[]} />);
    expect(within(open('experience-types')).queryByRole('option', { name: NO_EXP_ES })).not.toBeNull();
    expect(within(open('preferred-types')).queryByRole('option', { name: NO_EXP_ES })).toBeNull();
  });

  it('picking it clears the others, and picking another clears it', () => {
    render(<Harness initial={['adicciones', 'psicosis']} />);
    let lb = open('experience-types');
    pick(lb, NO_EXP_ES);
    expect(checked(open('experience-types'))).toEqual(['sin_experiencia']);
    lb = open('experience-types');
    pick(lb, 'Psicosis');
    expect(checked(open('experience-types'))).toEqual(['psicosis']);
  });

  it('key is present in es and pt-BR', () => {
    expect((es as any).workerRegistration.generalInfo[KEY]).toBe(NO_EXP_ES);
    expect((ptBR as any).workerRegistration.generalInfo[KEY]).toBe('Sem experiência prévia');
  });

  // Spec 131 F11/BO-06: picking the exclusive option clears the others, and the field says so.
  it('experience field shows the hint that "Sin experiencia previa" replaces the others', () => {
    render(<Harness initial={[]} />);
    expect(screen.getByText(/reemplaza las demás/i)).toBeInTheDocument();
  });

  // Spec 131 F17/BO-07: option labels follow the app language.
  it('in pt-BR no combobox option is left in Spanish ("Trastorno ...")', () => {
    locale.current = 'pt';
    render(<Harness initial={[]} />);
    for (const id of ['experience-types', 'preferred-types']) {
      const names = within(open(id)).getAllByRole('option').map((o) => o.textContent ?? '');
      expect(names.filter((n) => /trastorno/i.test(n))).toEqual([]);
    }
  });
});
