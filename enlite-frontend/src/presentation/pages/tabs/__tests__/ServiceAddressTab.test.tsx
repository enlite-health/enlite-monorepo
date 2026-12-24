import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';
import { render, fireEvent, waitFor, screen, act } from '@testing-library/react';
import { ServiceAddressTab } from '../ServiceAddressTab';
import { Toaster } from '@presentation/components/molecules/Toaster';
import { useToastStore } from '@presentation/stores/toastStore';
import { useAutoSave } from '@presentation/hooks/useAutoSave';
import { useWorkerApi } from '@presentation/hooks/useWorkerApi';
import i18n from 'i18next';
import esJson from '@infrastructure/i18n/locales/es.json';

const mockTriggerSave = vi.fn();
// eslint-disable-next-line @typescript-eslint/no-explicit-any
let autocompleteProps: any = null;
const mockSaveServiceArea = vi.fn().mockResolvedValue(undefined);
const mockGetProgress = vi.fn().mockResolvedValue({
  serviceAddress: 'Av. Corrientes 1234',
  serviceAddressComplement: '',
  serviceRadiusKm: 10,
  serviceCity: 'Buenos Aires',
  servicePostalCode: 'C1043',
  serviceNeighborhood: 'Palermo',
  serviceLat: -34.6037,
  serviceLng: -58.3816,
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

vi.mock('@presentation/stores/workerRegistrationStore', () => ({
  useWorkerRegistrationStore: vi.fn((selector: (state: any) => any) => {
    const state = {
      data: {
        generalInfo: {
          profilePhoto: null, fullName: '', lastName: '', cpf: '', phone: '',
          email: '', birthDate: '', sex: '', gender: '', documentType: 'DNI',
          professionalLicense: '', languages: [], profession: '', knowledgeLevel: '',
          experienceTypes: [], yearsExperience: '', preferredTypes: [], preferredAgeRange: '',
        },
        serviceAddress: { serviceRadius: 10, address: 'Av. Corrientes 1234', complement: '', acceptsRemoteService: false },
        availability: { schedule: [] },
      },
      isFieldReadonly: () => false,
    };
    return selector(state);
  }),
}));

vi.mock('@presentation/components/molecules', () => ({
  // Spec 131 (T008): a dirección precisa ser digitável sem escolher sugestão (é o que a prestadora
  // faz); o complemento expõe o placeholder que a tela recebe.
  // `address-pick` simula ESCOLHER na lista, na ordem do componente real: onChange(texto) e depois onPlaceSelected.
  GooglePlacesAutocomplete: (props: {
    value: string; onChange: (v: string) => void; error?: string; guessFirstPredictionOnEnter?: boolean;
    onPlaceSelected?: (p: unknown) => void;
  }) => {
    autocompleteProps = props;
    return (
      <>
        <input data-testid="address-mock" value={props.value} onChange={(e) => props.onChange(e.target.value)} />
        <button type="button" data-testid="address-pick" onClick={() => {
          props.onChange('Av. Santa Fe 2000, CABA, Argentina');
          props.onPlaceSelected?.({ geometry: { location: { lat: () => -34.5956, lng: () => -58.3953 } } });
        }} />
        {props.error && <span data-testid="address-error">{props.error}</span>}
      </>
    );
  },
  AddressField: ({ placeholder }: { placeholder?: string }) => (
    <input data-testid="complement-mock" placeholder={placeholder} />
  ),
  InputWithIcon: () => null,
  ServiceAreaMap: ({ lat, lng, address }: { lat: number; lng: number; address?: string | null }) => (
    <div data-testid="service-area-map-mock" data-lat={lat} data-lng={lng} data-address={address ?? ''} />
  ),
}));

vi.mock('@presentation/components/shared/DistanceSlider', () => ({
  DistanceSlider: () => null,
}));

vi.mock('@application/use-cases/extractAddressComponents', () => ({
  extractAddressComponents: vi.fn().mockReturnValue({
    city: 'Buenos Aires',
    postalCode: 'C1043',
    neighborhood: 'Palermo',
    state: 'Buenos Aires',
    country: 'Argentina',
  }),
}));

describe('ServiceAddressTab - Auto Save & Toast', () => {
  beforeEach(() => {
    vi.clearAllMocks();
    useToastStore.setState({ toasts: [] });
    vi.mocked(useAutoSave).mockReturnValue(mockTriggerSave);
    vi.mocked(useWorkerApi).mockReturnValue({
      saveServiceArea: mockSaveServiceArea,
      getProgress: mockGetProgress,
      initWorker: vi.fn(),
      saveStep: vi.fn(),
      saveGeneralInfo: vi.fn(),
      saveAvailability: vi.fn(),
    } as any);
    Element.prototype.scrollIntoView = vi.fn();
  });

  it('should call useAutoSave with a save function', () => {
    render(<ServiceAddressTab />);
    expect(useAutoSave).toHaveBeenCalledWith(expect.any(Function), 500, expect.any(Function));
  });

  it('should trigger auto-save on form blur', () => {
    const { container } = render(<ServiceAddressTab />);
    const form = container.querySelector('form')!;
    fireEvent.blur(form);
    expect(mockTriggerSave).toHaveBeenCalled();
  });

  it('should call saveServiceArea when auto-save function executes', async () => {
    render(<ServiceAddressTab />);
    // Spec 131 (F03): the save needs the saved point restored from getProgress first.
    await waitFor(() => expect(mockGetProgress).toHaveBeenCalled());
    await act(async () => { await Promise.resolve(); });
    const saveFn = vi.mocked(useAutoSave).mock.calls[0][0];
    await saveFn();
    expect(mockSaveServiceArea).toHaveBeenCalledWith(
      expect.objectContaining({
        serviceRadiusKm: expect.any(Number),
      }),
    );
  });

  it('shows a success toast when auto-save succeeds', async () => {
    mockSaveServiceArea.mockResolvedValueOnce(undefined);
    render(<><ServiceAddressTab /><Toaster /></>);

    await waitFor(() => expect(mockGetProgress).toHaveBeenCalled());

    const saveFn = vi.mocked(useAutoSave).mock.calls[0][0];
    await act(async () => { await saveFn(); });

    expect(await screen.findByTestId('toast-success')).toBeTruthy();
  });

  it('shows an error toast when auto-save fails', async () => {
    render(<><ServiceAddressTab /><Toaster /></>);

    await waitFor(() => expect(mockGetProgress).toHaveBeenCalled());

    const onError = vi.mocked(useAutoSave).mock.calls[0][2]!;
    act(() => onError(new Error('Network error')));

    expect(await screen.findByTestId('toast-error')).toBeTruthy();
  });

  it('F01: a network failure shows the friendly offline text, not "Failed to fetch"', async () => {
    render(<><ServiceAddressTab /><Toaster /></>);
    await waitFor(() => expect(mockGetProgress).toHaveBeenCalled());

    const onError = vi.mocked(useAutoSave).mock.calls[0][2]!;
    act(() => onError(new TypeError('Failed to fetch')));

    const toast = await screen.findByTestId('toast-error');
    expect(toast.textContent).toContain(esJson.profile.saveOffline);
    expect(toast.textContent).not.toContain('Failed to fetch');
  });

  it('should render read-only city and postal code fields', async () => {
    const { getByTestId } = render(<ServiceAddressTab />);
    await waitFor(() => expect(mockGetProgress).toHaveBeenCalled());
    expect(getByTestId('service-city-readonly')).toBeTruthy();
    expect(getByTestId('service-postal-code-readonly')).toBeTruthy();
  });

  it('should populate city and postal code from getProgress response', async () => {
    const { getByTestId } = render(<ServiceAddressTab />);
    await waitFor(() => expect(mockGetProgress).toHaveBeenCalled());

    const cityInput = getByTestId('service-city-readonly') as HTMLInputElement;
    const postalInput = getByTestId('service-postal-code-readonly') as HTMLInputElement;

    expect(cityInput.value).toBe('Buenos Aires');
    expect(postalInput.value).toBe('C1043');
  });

  it('should render ServiceAreaMap with coordinates from getProgress', async () => {
    const { getByTestId } = render(<ServiceAddressTab />);
    await waitFor(() => expect(mockGetProgress).toHaveBeenCalled());

    const mapMock = getByTestId('service-area-map-mock');
    expect(mapMock.getAttribute('data-lat')).toBe('-34.6037');
    expect(mapMock.getAttribute('data-lng')).toBe('-58.3816');
  });

  it('should include city, postalCode and neighborhood in auto-save payload', async () => {
    render(<ServiceAddressTab />);
    await waitFor(() => expect(mockGetProgress).toHaveBeenCalled());

    const saveFn = vi.mocked(useAutoSave).mock.calls[0][0];
    await saveFn();

    expect(mockSaveServiceArea).toHaveBeenCalledWith(
      expect.objectContaining({
        city: 'Buenos Aires',
        postalCode: 'C1043',
        neighborhood: 'Palermo',
      }),
    );
  });

  // ── Spec 131 / T008 ───────────────────────────────────────────────────────
  // F03: digitar a dirección e sair sem escolher sugestão gravava lat=0/lng=0 e mostrava
  // "guardada con éxito" — e o cadastro seguia faltando a dirección.
  describe('dirección digitada sem escolher sugestão', () => {
    // O hook real dispara o save no blur; o mock do arquivo não. Aqui o disparo chama o save de
    // verdade (como o hook faz depois do debounce), para medir o que a prestadora vê.
    function runSaveOnTrigger(): void {
      vi.mocked(useAutoSave).mockImplementation(((saveFn: () => Promise<void>, _d: number, onError?: (e: unknown) => void) =>
        () => { void saveFn().catch((e) => onError?.(e)); }) as unknown as typeof useAutoSave);
    }

    it('sem sugestão escolhida não chama a API nem mostra "guardada con éxito"', async () => {
      runSaveOnTrigger();
      // Prestadora nova: nada gravado, nenhum ponto.
      mockGetProgress.mockResolvedValueOnce({});
      const { container } = render(<><ServiceAddressTab /><Toaster /></>);
      await waitFor(() => expect(mockGetProgress).toHaveBeenCalled());

      fireEvent.change(screen.getByTestId('address-mock'), { target: { value: 'Av. Corrientes 1234' } });
      await act(async () => { fireEvent.blur(container.querySelector('form')!); });

      expect(mockSaveServiceArea).not.toHaveBeenCalled();
      expect(screen.queryByTestId('toast-success')).toBeNull();
    });

    // Controle (verde hoje e depois): endereço já gravado, com ponto, continua gravando — mexer no
    // raio não pode ser bloqueado pelo conserto do F03.
    it('controle: dirección já gravada com ponto continua gravando', async () => {
      runSaveOnTrigger();
      const { container } = render(<ServiceAddressTab />);
      await waitFor(() => expect(mockGetProgress).toHaveBeenCalled());
      await act(async () => { await Promise.resolve(); });

      await act(async () => { fireEvent.blur(container.querySelector('form')!); });

      expect(mockSaveServiceArea).toHaveBeenCalledTimes(1);
    });
  });

  // Regra do Gabriel (24/12): a dirección só vale ESCOLHIDA na lista; só escrever não salva.
  describe('dirección só vale escolhida na lista', () => {
    function runSaveOnTrigger(): void {
      vi.mocked(useAutoSave).mockImplementation(((saveFn: () => Promise<void>, _d: number, onError?: (e: unknown) => void) =>
        () => { void saveFn().catch((e) => onError?.(e)); }) as unknown as typeof useAutoSave);
    }
    const blurForm = async (c: HTMLElement): Promise<void> => { await act(async () => { fireEvent.blur(c.querySelector('form')!); }); };

    it('escolher na lista grava o ponto da sugestão', async () => {
      runSaveOnTrigger();
      mockGetProgress.mockResolvedValueOnce({});
      render(<ServiceAddressTab />);
      await waitFor(() => expect(mockGetProgress).toHaveBeenCalled());

      await act(async () => { fireEvent.click(screen.getByTestId('address-pick')); });

      expect(mockSaveServiceArea).toHaveBeenCalledTimes(1);
      expect(mockSaveServiceArea).toHaveBeenCalledWith(expect.objectContaining({ lat: -34.5956, lng: -58.3953 }));
    });

    it('escolher e DEPOIS editar o texto não grava (nem com o ponto da escolha anterior) e mostra o erro', async () => {
      runSaveOnTrigger();
      mockGetProgress.mockResolvedValueOnce({});
      const { container } = render(<ServiceAddressTab />);
      await waitFor(() => expect(mockGetProgress).toHaveBeenCalled());
      await act(async () => { fireEvent.click(screen.getByTestId('address-pick')); });
      mockSaveServiceArea.mockClear();

      fireEvent.change(screen.getByTestId('address-mock'), { target: { value: 'Av. Santa Fe 2000, Rosario' } });
      await blurForm(container);

      expect(mockSaveServiceArea).not.toHaveBeenCalled();
      expect(screen.getByTestId('address-error')).toBeTruthy();
    });

    it('endereço antigo gravado em (0,0): mexer no raio ou sair do campo não grava até escolher', async () => {
      runSaveOnTrigger();
      mockGetProgress.mockResolvedValueOnce({ serviceAddress: 'Calle digitada 123', serviceRadiusKm: 10, serviceLat: 0, serviceLng: 0 });
      const { container } = render(<ServiceAddressTab />);
      await waitFor(() => expect(mockGetProgress).toHaveBeenCalled());
      await act(async () => { await Promise.resolve(); });

      await blurForm(container);
      expect(mockSaveServiceArea).not.toHaveBeenCalled();

      await act(async () => { fireEvent.click(screen.getByTestId('address-pick')); });
      expect(mockSaveServiceArea).toHaveBeenCalledTimes(1);
    });

    it('Enter sem seta não escolhe: a tela desliga o chute da 1ª sugestão', async () => {
      render(<ServiceAddressTab />);
      await waitFor(() => expect(mockGetProgress).toHaveBeenCalled());
      expect(autocompleteProps?.guessFirstPredictionOnEnter).toBe(false);
    });

    it('o mapa não recebe o texto digitado (não desenha pino que não é gravado)', async () => {
      mockGetProgress.mockResolvedValueOnce({});
      render(<ServiceAddressTab />);
      await waitFor(() => expect(mockGetProgress).toHaveBeenCalled());
      fireEvent.change(screen.getByTestId('address-mock'), { target: { value: 'Av. Corrientes 1234' } });
      expect(screen.getByTestId('service-area-map-mock').getAttribute('data-address')).toBe('');
    });
  });

  // F18: "Apto/Bloco" é português; a tela em espanhol (Argentina) diz "Piso/Depto".
  describe('placeholder do complemento em espanhol', () => {
    afterEach(async () => {
      i18n.removeResourceBundle('es', 'translation');
      await i18n.changeLanguage('pt-BR');
    });

    it('é "Piso/Depto/etc"', async () => {
      i18n.addResourceBundle('es', 'translation', esJson, true, true);
      await i18n.changeLanguage('es');

      render(<ServiceAddressTab />);

      expect(screen.getByTestId('complement-mock').getAttribute('placeholder')).toBe('Piso/Depto/etc');
    });
  });
});
