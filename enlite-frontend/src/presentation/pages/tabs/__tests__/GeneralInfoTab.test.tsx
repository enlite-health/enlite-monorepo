import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';
import { render, fireEvent, screen, act } from '@testing-library/react';
import { GeneralInfoTab } from '../GeneralInfoTab';
import { Toaster } from '@presentation/components/molecules/Toaster';
import { useToastStore } from '@presentation/stores/toastStore';
import { useAutoSave } from '@presentation/hooks/useAutoSave';
import { useWorkerApi } from '@presentation/hooks/useWorkerApi';
import { useWorkerRegistrationStore } from '@presentation/stores/workerRegistrationStore';
import { ApiError } from '@infrastructure/http/ApiError';
import { chooseCombo } from '@presentation/components/atoms/Combobox/testUtils';

// i18n determinístico: t(key, defaultValue) → defaultValue (texto amigável).
// Mantém os demais exports (ex.: initReactI18next, usado por config.ts).
// Spec 131 (T008): o texto de erro de rede tem de vir do `es.json` REAL, não do default que o
// componente passa — senão o teste aprova uma chave que nunca foi escrita. `realEs` liga isso só
// onde o teste pede; todo o resto do arquivo segue com o comportamento acima.
const i18nMode = vi.hoisted(() => ({ realEs: false }));

vi.mock('react-i18next', async (importOriginal) => {
  const actual = await importOriginal<typeof import('react-i18next')>();
  const es = (await import('@infrastructure/i18n/locales/es.json')).default as Record<string, unknown>;
  const fromEs = (key: string): string | undefined => {
    const found = key.split('.').reduce<unknown>(
      (node, part) => (node && typeof node === 'object' ? (node as Record<string, unknown>)[part] : undefined),
      es,
    );
    return typeof found === 'string' ? found : undefined;
  };
  return {
    ...actual,
    useTranslation: () => ({
      t: (key: string, def?: string) => (i18nMode.realEs ? (fromEs(key) ?? def ?? key) : (def ?? key)),
      i18n: { language: 'es', changeLanguage: vi.fn() },
    }),
  };
});

const mockTriggerSave = vi.fn();
// A rota agora devolve o cadastro COMO O BANCO FICOU (escrita confirmada).
// O mock precisa refletir isso: um save que não devolve estado é o defeito
// que este contrato eliminou, não um cenário a simular.
const serverAfterSave = {
  id: 'worker-1', authUid: 'auth-1', email: 'a@b.c',
  country: 'AR', timezone: 'America/Argentina/Buenos_Aires',
  createdAt: '2026-01-01', updatedAt: '2026-01-01',
  phone: '+5491151265663',
  missingFields: [] as string[],
};
const mockSaveGeneralInfo = vi.fn().mockResolvedValue(serverAfterSave);
const mockGetProgress = vi.fn().mockResolvedValue({
  firstName: 'John',
  lastName: 'Doe',
  email: 'john@test.com',
  phone: '+5411999999',
  birthDate: '1990-01-01',
  sex: 'male',
  gender: 'male',
  documentType: 'DNI',
  documentNumber: '12345678',
  languages: ['es'],
  profession: 'AT',
  knowledgeLevel: 'SECONDARY',
  experienceTypes: ['adicciones'],
  yearsExperience: '0_2',
  preferredTypes: ['psicosis'],
  preferredAgeRange: 'adults',
  profilePhotoUrl: null,
  titleCertificate: 'ABC-123',
});

vi.mock('@presentation/hooks/useAutoSave', () => ({
  useAutoSave: vi.fn(),
}));

vi.mock('@presentation/hooks/useWorkerApi', () => ({
  useWorkerApi: vi.fn(),
}));

vi.mock('@hookform/resolvers/zod', () => ({
  zodResolver: () => async (values: any) => ({ values, errors: {} }),
}));

// Estado do store configurável por teste (simula o que o hydrateFromServer já
// deixou no store antes da aba montar — inclusive valores preservados quando o
// backend devolve null).
const mockUpdateGeneralInfo = vi.fn();
const mockHydrateFromServer = vi.fn();
function setStoreGeneralInfo(overrides: Record<string, unknown> = {}): void {
  const state = {
    data: {
      generalInfo: {
        profilePhoto: null, fullName: '', lastName: '', cpf: '', phone: '',
        email: '', birthDate: '', sex: '', gender: '', documentType: 'DNI',
        professionalLicense: '', languages: [], profession: '', knowledgeLevel: '',
        experienceTypes: [], yearsExperience: '', preferredTypes: [], preferredAgeRange: '',
        ...overrides,
      },
      serviceAddress: { serviceRadius: 10, address: '', complement: '', acceptsRemoteService: false },
      availability: { schedule: [] },
    },
    isFieldReadonly: () => false,
    updateGeneralInfo: mockUpdateGeneralInfo,
    hydrateFromServer: mockHydrateFromServer,
  };
  vi.mocked(useWorkerRegistrationStore).mockImplementation((selector: (s: any) => any) => selector(state));
}

vi.mock('@presentation/stores/workerRegistrationStore', () => ({
  useWorkerRegistrationStore: vi.fn(),
}));

vi.mock('@presentation/components/shared/PhoneInputIntl', () => ({
  PhoneInputIntl: () => null,
}));

vi.mock('@presentation/utils/imageCompression', () => ({
  compressImage: vi.fn((data: string) => Promise.resolve(data)),
}));

describe('GeneralInfoTab - Auto Save & Toast', () => {
  beforeEach(() => {
    vi.clearAllMocks();
    useToastStore.setState({ toasts: [] });
    setStoreGeneralInfo();
    vi.mocked(useAutoSave).mockReturnValue(mockTriggerSave);
    vi.mocked(useWorkerApi).mockReturnValue({
      saveGeneralInfo: mockSaveGeneralInfo,
      getProgress: mockGetProgress,
      initWorker: vi.fn(),
      saveStep: vi.fn(),
      saveServiceArea: vi.fn(),
      saveAvailability: vi.fn(),
    } as any);
    Element.prototype.scrollIntoView = vi.fn();
  });

  afterEach(() => {
    i18nMode.realEs = false;
    vi.useRealTimers();
  });

  it('should call useAutoSave with a save function', () => {
    render(<GeneralInfoTab />);
    expect(useAutoSave).toHaveBeenCalledWith(expect.any(Function), 500, expect.any(Function));
  });

  it('should trigger auto-save on form blur', () => {
    const { container } = render(<GeneralInfoTab />);
    const form = container.querySelector('form')!;
    fireEvent.blur(form);
    expect(mockTriggerSave).toHaveBeenCalled();
  });

  // ───────────────────────────────────────────────────────────────────────────
  // Regressão 31/08 — cada combobox tem de disparar o autosave SOZINHO.
  //
  // A tela não tem botão Guardar. Quem entra para corrigir UM dropdown e sai
  // nunca gera blur dentro do form: sem `triggerSave` no `onChange`, o PUT
  // simplesmente não acontece e o valor some no reload. Foi o que travou 50
  // prestadoras. Este teste é a rede de unidade; a de integração
  // (worker-profile-fields-persist) confere o mesmo no banco, com stack real.
  // ───────────────────────────────────────────────────────────────────────────
  it.each([
    // [id, rótulo exibido] — o `t` do teste devolve a chave; as opções também vêm por chave (F17)
    ['sex', 'workerRegistration.generalInfo.female'],
    ['gender', 'workerRegistration.generalInfo.female'],
    ['profession', 'workerRegistration.generalInfo.CAREGIVER'],
    ['knowledgeLevel', 'workerRegistration.generalInfo.TERTIARY'],
    ['yearsExperience', 'workerRegistration.generalInfo.years3to5'], // 3_5
  ])('mudar o combobox #%s dispara o autosave sem precisar de blur', (id, rotulo) => {
    const { container } = render(<GeneralInfoTab />);
    const select = container.querySelector(`button#${id}`) as HTMLElement;
    expect(select, `combobox#${id} existe na tela`).toBeTruthy();

    // Zera DEPOIS do render. Sem isto a asserção é vácua: a montagem da tela já
    // chama `triggerSave` por conta própria, e o teste passaria idêntico com o
    // bug de volta — medido, foi o que aconteceu na primeira versão deste caso.
    mockTriggerSave.mockClear();

    // SÓ a escolha. Nenhum blur, nenhum clique em campo vizinho — é assim que a
    // prestadora usa a tela quando volta para corrigir um campo só.
    // Com ≥3 opções o painel tem busca: fechar devolve o foco ao gatilho e o blur do campo de busca
    // (que o <form onBlur> enxerga) vale 1 save a mais. Sem ele (2 opções) só o `onChange` salva.
    // Contar exato mantém o teste morrendo se o `triggerSave` do `onChange` sair.
    fireEvent.click(select);
    const temBusca = container.querySelector('input[data-testid$="-search"]') !== null;
    chooseCombo(select, rotulo);

    expect(mockTriggerSave).toHaveBeenCalledTimes(temBusca ? 2 : 1);
  });

  it('should trigger auto-save when an input field blurs', () => {
    const { container } = render(<GeneralInfoTab />);
    const input = container.querySelector('input#fullName')!;
    fireEvent.blur(input);
    expect(mockTriggerSave).toHaveBeenCalled();
  });

  // ───────────────────────────────────────────────────────────────────────────
  // REGRESSÃO do bug "os campos aparecem e somem" (reproduzido em prod
  // 2026-06-29 na conta do próprio dono): o worker tinha o nome preservado no
  // store (hydrateFromServer mantém o valor local quando o backend devolve
  // null), mas a aba fazia `getProgress()` + `reset({ fullName: x || '' })` e
  // ZERAVA o campo. O fix removeu esse reset — o form é populado SÓ pelos
  // defaultValues (store). Este teste prova que o campo carrega e NÃO some.
  // ───────────────────────────────────────────────────────────────────────────
  it('mantém os campos preenchidos quando vêm do store (não some)', async () => {
    setStoreGeneralInfo({ fullName: 'Gabriel', lastName: 'Stein', cpf: '20-12345678-9' });
    // Mesmo que o backend devolvesse null, não pode haver wipe.
    mockGetProgress.mockResolvedValue({ firstName: null, lastName: null, documentNumber: null });

    const { container } = render(<GeneralInfoTab />);
    const fullName = container.querySelector('input#fullName') as HTMLInputElement;
    const lastName = container.querySelector('input#lastName') as HTMLInputElement;

    expect(fullName.value).toBe('Gabriel');
    expect(lastName.value).toBe('Stein');

    // Espera além de qualquer microtask/effect — se houvesse reset, zeraria aqui.
    await act(async () => { await new Promise((r) => setTimeout(r, 50)); });

    expect((container.querySelector('input#fullName') as HTMLInputElement).value).toBe('Gabriel');
    expect((container.querySelector('input#lastName') as HTMLInputElement).value).toBe('Stein');
    // A aba não deve buscar do backend nem dar reset.
    expect(mockGetProgress).not.toHaveBeenCalled();
  });

  it('should call saveGeneralInfo when auto-save function executes', async () => {
    render(<GeneralInfoTab />);
    const saveFn = vi.mocked(useAutoSave).mock.calls[0][0];
    await act(async () => { await saveFn(); });
    expect(mockSaveGeneralInfo).toHaveBeenCalledWith(
      expect.objectContaining({
        termsAccepted: true,
        privacyAccepted: true,
      }),
    );
  });

  // ── Escrita confirmada (incidente 08/09/2026) ────────────────────────────
  //
  // O store passou a ser sincronizado com a RESPOSTA DO SERVIDOR, nunca com o
  // payload enviado. Era o eco do próprio envio que mantinha na tela — e no
  // localStorage — um telefone que o banco nunca gravou.
  it('sincroniza o store com a RESPOSTA do servidor, não com o payload enviado', async () => {
    setStoreGeneralInfo({ fullName: 'Gabriel', lastName: 'Stein' });
    render(<GeneralInfoTab />);
    const saveFn = vi.mocked(useAutoSave).mock.calls[0][0];
    await act(async () => { await saveFn(); });

    expect(mockHydrateFromServer).toHaveBeenCalledWith(serverAfterSave, { authoritative: true });
    // O caminho antigo (gravar o que mandamos) não pode voltar.
    expect(mockUpdateGeneralInfo).not.toHaveBeenCalled();
  });

  // ── Ramo DEGRADADO do 200 (BLOCKER do gate, 08/09/2026) ──────────────────
  //
  // O PUT tem dois ramos de 200. O degradado — `{ message, missingFields: null }`
  // — vem SEM campos de perfil. Entregá-lo ao hidratador autoritativo apagava o
  // cadastro do store e do localStorage, e no remount da aba o autosave gravava
  // o cadastro VAZIO no banco, com toast verde. Pior que o bug que este arquivo
  // conserta.

  it('escrita NÃO confirmada não toca o store — nunca apaga o cadastro', async () => {
    setStoreGeneralInfo({ fullName: 'Gabriel', lastName: 'Stein' });
    mockSaveGeneralInfo.mockResolvedValueOnce({ message: 'General info saved', missingFields: null });
    render(<GeneralInfoTab />);
    const saveFn = vi.mocked(useAutoSave).mock.calls[0][0];
    await act(async () => { await saveFn(); });

    expect(mockHydrateFromServer).not.toHaveBeenCalled();
    expect(mockUpdateGeneralInfo).not.toHaveBeenCalled();
  });

  it('escrita NÃO confirmada avisa a prestadora — não dá sucesso liso', async () => {
    mockSaveGeneralInfo.mockResolvedValueOnce({ message: 'General info saved', missingFields: null });
    render(<><GeneralInfoTab /><Toaster /></>);
    const saveFn = vi.mocked(useAutoSave).mock.calls[0][0];
    await act(async () => { await saveFn(); });

    expect(await screen.findByTestId('toast-error')).toBeTruthy();
    expect(screen.queryByTestId('toast-success')).toBeNull();
  });

  it('resposta SEM telefone: hidrata o perfil e rebaselina o dirty com vazio', async () => {
    // O `?? ''` é o que mantém o campo "sujo" quando o backend não persistiu o
    // número — sem ele, o telefone nunca mais é reenviado (o laço das 129).
    const semTelefone = { ...serverAfterSave, phone: undefined };
    mockSaveGeneralInfo.mockResolvedValueOnce(semTelefone);
    render(<GeneralInfoTab />);
    const saveFn = vi.mocked(useAutoSave).mock.calls[0][0];
    await act(async () => { await saveFn(); });

    expect(mockHydrateFromServer).toHaveBeenCalledWith(semTelefone, { authoritative: true });
  });

  it('shows a success toast when auto-save succeeds', async () => {
    render(<><GeneralInfoTab /><Toaster /></>);

    const saveFn = vi.mocked(useAutoSave).mock.calls[0][0];
    await act(async () => { await saveFn(); });

    expect(await screen.findByTestId('toast-success')).toBeTruthy();
  });

  it('shows an error toast when auto-save fails', async () => {
    render(<><GeneralInfoTab /><Toaster /></>);

    const onError = vi.mocked(useAutoSave).mock.calls[0][2]!;
    act(() => onError(new Error('Save failed')));

    expect(await screen.findByTestId('toast-error')).toBeTruthy();
  });

  // Regressão: o erro de telefone duplicado NUNCA pode mostrar SQL cru ao worker.
  describe('erro de telefone (PHONE_NOT_AVAILABLE)', () => {
    it('mostra mensagem amigável e NUNCA o SQL cru quando o backend retorna code PHONE_NOT_AVAILABLE', async () => {
      const apiError = new ApiError(
        {
          success: false,
          // mesmo que o backend mandasse uma mensagem feia, o code manda:
          error: 'El teléfono ingresado no puede ser utilizado.',
          code: 'PHONE_NOT_AVAILABLE',
        },
        409,
      );

      render(<><GeneralInfoTab /><Toaster /></>);

      // O autosave traduz o erro via onError → toast amigável (nunca SQL cru).
      const onError = vi.mocked(useAutoSave).mock.calls[0][2]!;
      act(() => onError(apiError));

      const toast = await screen.findByTestId('toast-error');

      expect(toast.textContent).toContain('no puede ser utilizado');
      // Garantia central: jamais expor detalhes de SQL/constraint.
      expect(toast.textContent?.toLowerCase()).not.toContain('duplicate key');
      expect(toast.textContent?.toLowerCase()).not.toContain('constraint');
      expect(toast.textContent?.toLowerCase()).not.toContain('idx_workers_phone_unique');
    });
  });

  // ── Spec 131 / T008 — gravar sem perder dado ─────────────────────────────
  // F01: sem rede, a prestadora via "Failed to fetch" (texto cru do fetch, em inglês).
  it('falha de rede mostra "No pudimos guardar" em espanhol, nunca o texto cru do fetch', async () => {
    i18nMode.realEs = true;
    render(<><GeneralInfoTab /><Toaster /></>);

    const onError = vi.mocked(useAutoSave).mock.calls[0][2]!;
    act(() => onError(new TypeError('Failed to fetch')));

    const toast = await screen.findByTestId('toast-error');
    expect(toast.textContent).toContain('No pudimos guardar');
    expect(toast.textContent).not.toContain('Failed to fetch');
  });

  // F02: o form só gravava no blur. Aqui o hook é o REAL (o mock do arquivo não grava nada), para
  // medir o que a prestadora vê: digitou, parou ~1,5 s, tem de gravar — sem tirar o foco.
  describe('grava ao digitar, sem blur (debounce 1500 ms)', () => {
    async function renderWithRealAutoSave(): Promise<HTMLElement> {
      const actual = await vi.importActual<typeof import('@presentation/hooks/useAutoSave')>(
        '@presentation/hooks/useAutoSave',
      );
      vi.mocked(useAutoSave).mockImplementation(actual.useAutoSave);
      vi.useFakeTimers();
      const { container } = render(<GeneralInfoTab />);
      // Esvazia qualquer save da própria montagem: o que vale é o que o DIGITAR dispara.
      await act(async () => { vi.advanceTimersByTime(3000); });
      mockSaveGeneralInfo.mockClear();
      return container;
    }

    it('digitar sem blur e esperar 1600 ms chama saveGeneralInfo', async () => {
      const container = await renderWithRealAutoSave();
      const input = container.querySelector('input#fullName') as HTMLInputElement;

      fireEvent.input(input, { target: { value: 'Gabriel' } });
      await act(async () => { vi.advanceTimersByTime(1600); });

      expect(mockSaveGeneralInfo).toHaveBeenCalledTimes(1);
    });

    // Controle: data parcial nunca pode virar save (grava lixo no banco). Hoje passa por
    // ausência de save nenhum; passa a valer de verdade quando o onInput existir (T202).
    it('controle: data de nascimento parcial ("12/0") não chama o save', async () => {
      const container = await renderWithRealAutoSave();
      const input = container.querySelector('input#birthDate') as HTMLInputElement;

      fireEvent.input(input, { target: { value: '12/0' } });
      await act(async () => { vi.advanceTimersByTime(1600); });

      expect(mockSaveGeneralInfo).not.toHaveBeenCalled();
    });
  });
});
