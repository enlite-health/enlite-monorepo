export interface WorkerServiceArea {
  id: string;
  workerId: string;
  address: string;
  addressComplement?: string;
  serviceRadiusKm: number;
  lat: number;
  lng: number;
  city?: string;
  postalCode?: string;
  neighborhood?: string;
  createdAt: Date;
  updatedAt: Date;
}

export interface CreateServiceAreaDTO {
  workerId: string;
  address: string;
  /** undefined = manter o gravado (só em replaceByWorkerId); null/'' = apagar. */
  addressComplement?: string | null;
  serviceRadiusKm: number;
  lat: number;
  lng: number;
  city?: string;
  postalCode?: string;
  neighborhood?: string;
}

/**
 * Ponto vivo da área de atendimento — a MESMA régua da migration 625 (D1036): coordenada presente, finita, dentro do domínio
 * (lat ±90, lng ±180) e diferente de (0,0). O (0,0) é o que a tela gravava quando a pessoa digitava sem escolher a sugestão:
 * o cadastro aparecia "guardado con éxito" e a prestadora ia parar em Bloqueados.
 */
export function temPontoVivo(lat: unknown, lng: unknown): boolean {
  if (typeof lat !== 'number' || typeof lng !== 'number') return false;
  if (!Number.isFinite(lat) || !Number.isFinite(lng)) return false;
  if (lat < -90 || lat > 90 || lng < -180 || lng > 180) return false;
  return !(lat === 0 && lng === 0);
}

/** Mensagem de recusa (es-AR), mostrada direto pelas telas que exibem o `error` da API. */
export const AREA_SEM_PONTO_ERRO =
  'No pudimos ubicar esa dirección en el mapa. Elegí la dirección en la lista de sugerencias.';
