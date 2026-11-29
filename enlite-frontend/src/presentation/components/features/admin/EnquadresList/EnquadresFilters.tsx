/**
 * EnquadresFilters — filtros da lista global de enquadres (spec 076). Status, entrevistador, país e as datas Desde/Hasta aplicam
 * (as datas, ao sair do par Desde/Hasta, no Enter ou no Aplicar; data invertida ou acima de 92 dias é ajustada, não trava; data vazia/incompleta não chama a API); só a busca fica em
 * rascunho até "Aplicar" (ou Enter), que também reaplica as datas e valida o período ANTES de qualquer chamada. O país só aparece quando o
 * escopo do ator tem mais de um. Desde/Hasta mostram o intervalo que o servidor resolveu quando a URL não tem datas.
 */
import { useRef, useState, type FocusEvent, type JSX, type KeyboardEvent } from 'react';
import { useTranslation } from 'react-i18next';
import { Button } from '@presentation/components/atoms/Button';
import { Combobox } from '@presentation/components/atoms/Combobox';
import { Input } from '@presentation/components/atoms/Input';
import { getScopedCountryOptions } from '@presentation/pages/admin/patientsData';
import type { EnquadreEventStatus } from '@domain/entities/EnquadreEvent';
import { ENQUADRE_STATUSES, resolveRangeEdit, validateRange, type EnquadresListFilters, type RangeErrorCode } from './enquadresListParams';

interface Props {
  filters: EnquadresListFilters;
  /** Intervalo que o servidor resolveu (semana atual quando a URL não tem datas). */
  shownRange: { from: string; to: string } | null;
  hosts: readonly string[];
  countries: readonly string[];
  onChange: (next: Partial<EnquadresListFilters>) => void;
}

const Field = ({ id, label, children, className = '' }: { id: string; label: string; children: JSX.Element; className?: string }): JSX.Element => (
  <div className={`flex flex-col gap-1 ${className}`}>
    <label htmlFor={id} className="text-sm font-medium text-slate-900">{label}</label>
    {children}
  </div>
);

export function EnquadresFilters({ filters, shownRange, hosts, countries, onChange }: Props): JSX.Element {
  const { t } = useTranslation();
  const [draft, setDraft] = useState<{ from?: string; to?: string; q?: string }>({});
  const [rangeError, setRangeError] = useState<RangeErrorCode | null>(null);
  const from = draft.from ?? (filters.from || shownRange?.from || '');
  const to = draft.to ?? (filters.to || shownRange?.to || '');
  const q = draft.q ?? filters.q;

  const apply = (): void => {
    // Datas editadas e ainda não aplicadas: invertido/acima do teto se corrige (como no blur) em vez de dar erro.
    const side = edited.current;
    edited.current = null;
    const fixed = side === 'from' ? resolveRangeEdit('from', from, to) : side === 'to' ? resolveRangeEdit('to', to, from) : null;
    const f = fixed?.from ?? from;
    const t = fixed?.to ?? to;
    const err = validateRange(f, t);
    setRangeError(err);
    if (err) return;
    // Só grava as datas na URL se a pessoa as MUDOU: senão o favorito viraria a semana fixa que o servidor resolveu.
    const changed = f !== (filters.from || shownRange?.from || '') || t !== (filters.to || shownRange?.to || '');
    onChange({ ...(changed ? { from: f, to: t } : {}), q: q.trim(), page: 1 });
    setDraft({});
  };
  // O <input type="date"> emite valores intermediários enquanto a pessoa digita segmento a segmento (mês 01, depois 12...) e
  // trocar o valor de um campo que acabou de receber foco o derruba (e2e: clique no Hasta logo após o Desde). Por isso digitar
  // só grava o valor cru no rascunho (sem timer); a aplicação, com a correção do intervalo, sai quando a pessoa SAI do par
  // Desde/Hasta (blur para fora dele), no Enter ou no "Aplicar". Ir do Desde ao Hasta não aplica nada no meio.
  const edited = useRef<'from' | 'to' | null>(null);
  const commitDate = (side: 'from' | 'to', f: string, t: string): void => {
    edited.current = null;
    const next = side === 'from' ? resolveRangeEdit('from', f, t) : resolveRangeEdit('to', t, f);
    if (!next) return;
    setRangeError(null);
    setDraft((d) => ({ q: d.q }));
    onChange({ ...next, page: 1 });
  };
  const applyDate = (side: 'from' | 'to', value: string): void => {
    edited.current = side;
    setDraft((d) => ({ ...d, [side]: value }));
  };
  const onDateBlur = (ev: FocusEvent<HTMLInputElement>): void => {
    const next = ev.relatedTarget?.id;
    if (edited.current && next !== 'enq-from' && next !== 'enq-to') commitDate(edited.current, from, to);
  };
  const onEnter = (ev: KeyboardEvent<HTMLInputElement>): void => { if (ev.key === 'Enter') apply(); };
  const hostOptions = [...new Set([...hosts, ...(filters.host ? [filters.host] : [])])].map((h) => ({ value: h, label: h }));

  return (
    <div className="flex flex-wrap items-end gap-x-1.5 gap-y-3">
      {/* Grupo A (período, estado, país) e grupo B (entrevistador, busca, Aplicar): cada grupo não quebra por dentro; sem espaço lado a lado, o B desce INTEIRO e o Aplicar fica sempre ao lado do Buscar. */}
      <div className="flex items-end gap-1.5 shrink-0">
      <Field id="enq-from" label={t('admin.enquadres.filters.from')} className="shrink-0">
        <Input id="enq-from" className="!w-[148px]" type="date" inputSize="dense" value={from} onChange={(e) => applyDate('from', e.target.value)} onKeyDown={onEnter} onBlur={onDateBlur} data-testid="enquadres-filter-from" />
      </Field>
      <Field id="enq-to" label={t('admin.enquadres.filters.to')} className="shrink-0">
        <Input id="enq-to" className="!w-[148px]" type="date" inputSize="dense" value={to} onChange={(e) => applyDate('to', e.target.value)} onKeyDown={onEnter} onBlur={onDateBlur} data-testid="enquadres-filter-to" />
      </Field>
      <Field id="enq-status" label={t('admin.enquadres.filters.status')}>
        <div className="w-[186px] shrink-0">
          <Combobox
            id="enq-status"
            multiple
            inputSize="dense"
            placeholder={t('admin.enquadres.filters.statusAll')}
            value={filters.status}
            onChange={(v) => onChange({ status: ENQUADRE_STATUSES.filter((s) => v.includes(s)) as EnquadreEventStatus[], page: 1 })}
            options={ENQUADRE_STATUSES.map((s) => ({ value: s, label: t(`admin.enquadres.status.${s}`) }))}
            data-testid="enquadres-filter-status"
          />
        </div>
      </Field>
      {countries.length > 1 && (
        <Field id="enq-country" label={t('admin.enquadres.filters.country')}>
          <div className="w-44">
            <Combobox
              id="enq-country"
              inputSize="dense"
              value={filters.country}
              clearLabel={t('admin.enquadres.filters.countryAll')}
              onChange={(v) => onChange({ country: v, page: 1 })}
              options={getScopedCountryOptions(t, countries)}
              data-testid="enquadres-filter-country"
            />
          </div>
        </Field>
      )}
      </div>
      <div className="flex items-end gap-1.5 flex-1 min-w-[532px]">
      <Field id="enq-host" label={t('admin.enquadres.filters.host')} className="flex-1 min-w-[233px]">
        <div className="w-full">
          <Combobox
            id="enq-host"
            inputSize="dense"
            placeholder={t('admin.enquadres.filters.hostPlaceholder')}
            value={filters.host}
            clearLabel={t('admin.enquadres.filters.hostAll')}
            onChange={(v) => onChange({ host: v, page: 1 })}
            options={hostOptions}
            data-clarity-mask="True"
            data-testid="enquadres-filter-host"
          />
        </div>
      </Field>
      <Field id="enq-search" label={t('admin.enquadres.filters.search')} className="flex-1 min-w-[200px]">
        <Input id="enq-search" inputSize="dense" value={q} maxLength={50} placeholder={t('admin.enquadres.filters.searchPlaceholder')} onChange={(e) => setDraft((d) => ({ ...d, q: e.target.value }))} onKeyDown={onEnter} data-testid="enquadres-filter-search" />
      </Field>
      <Button variant="outline" size="sm" className="h-[35px] shrink-0" onClick={apply} data-testid="enquadres-filter-apply">{t('admin.enquadres.filters.apply')}</Button>
      </div>
      {rangeError && (
        <p role="alert" className="w-full text-sm text-red-600" data-testid="enquadres-range-error">{t(`admin.enquadres.errors.${rangeError}`)}</p>
      )}
    </div>
  );
}
