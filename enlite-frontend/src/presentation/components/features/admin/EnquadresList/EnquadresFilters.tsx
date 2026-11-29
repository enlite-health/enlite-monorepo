/**
 * EnquadresFilters — filtros da lista global de enquadres (spec 076). Status, entrevistador, país e as datas Desde/Hasta aplicam
 * (as datas, na pausa da digitação ou ao sair do campo; data invertida ou acima de 92 dias é ajustada, não trava; data vazia/incompleta não chama a API); só a busca fica em
 * rascunho até "Aplicar" (ou Enter), que também reaplica as datas e valida o período ANTES de qualquer chamada. O país só aparece quando o
 * escopo do ator tem mais de um. Desde/Hasta mostram o intervalo que o servidor resolveu quando a URL não tem datas.
 */
import { useEffect, useRef, useState, type JSX, type KeyboardEvent } from 'react';
import { useTranslation } from 'react-i18next';
import { Button } from '@presentation/components/atoms/Button';
import { Combobox } from '@presentation/components/atoms/Combobox';
import { Input } from '@presentation/components/atoms/Input';
import { getScopedCountryOptions } from '@presentation/pages/admin/patientsData';
import type { EnquadreEventStatus } from '@domain/entities/EnquadreEvent';
import { ENQUADRE_STATUSES, resolveRangeEdit, validateRange, type EnquadresListFilters, type RangeErrorCode } from './enquadresListParams';

/** Pausa de digitação que conta como "terminou" o período. */
const DATE_APPLY_MS = 500;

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
    if (timer.current) clearTimeout(timer.current);
    pending.current = null;
    const err = validateRange(from, to);
    setRangeError(err);
    if (err) return;
    // Só grava as datas na URL se a pessoa as MUDOU: senão o favorito viraria a semana fixa que o servidor resolveu.
    const changed = from !== (filters.from || shownRange?.from || '') || to !== (filters.to || shownRange?.to || '');
    onChange({ ...(changed ? { from, to } : {}), q: q.trim(), page: 1 });
    setDraft({});
  };
  // O <input type="date"> emite valores intermediários enquanto a pessoa digita segmento a segmento (mês 01, depois 12...):
  // corrigir/aplicar a cada tecla reescreveria a OUTRA ponta no meio da digitação. Por isso o valor cru vai ao rascunho na hora
  // e a aplicação (com a correção do intervalo) sai quando a digitação assenta: pausa de DATE_APPLY_MS ou saída do campo.
  const timer = useRef<ReturnType<typeof setTimeout> | null>(null);
  const pending = useRef<'from' | 'to' | null>(null);
  useEffect(() => () => { if (timer.current) clearTimeout(timer.current); }, []);
  const commitDate = (side: 'from' | 'to', f: string, t: string): void => {
    if (timer.current) clearTimeout(timer.current);
    pending.current = null;
    const next = side === 'from' ? resolveRangeEdit('from', f, t) : resolveRangeEdit('to', t, f);
    if (!next) return;
    setRangeError(null);
    setDraft((d) => ({ q: d.q }));
    onChange({ ...next, page: 1 });
  };
  const applyDate = (side: 'from' | 'to', value: string): void => {
    const f = side === 'from' ? value : from;
    const t = side === 'to' ? value : to;
    setDraft((d) => ({ ...d, [side]: value }));
    pending.current = side;
    if (timer.current) clearTimeout(timer.current);
    timer.current = setTimeout(() => commitDate(side, f, t), DATE_APPLY_MS);
  };
  const flushDate = (): void => { if (pending.current) commitDate(pending.current, from, to); };
  const onEnter = (ev: KeyboardEvent<HTMLInputElement>): void => { if (ev.key === 'Enter') apply(); };
  const hostOptions = [...new Set([...hosts, ...(filters.host ? [filters.host] : [])])].map((h) => ({ value: h, label: h }));

  return (
    <div className="flex flex-wrap items-end gap-x-1.5 gap-y-3">
      {/* Grupo A (período, estado, país) e grupo B (entrevistador, busca, Aplicar): cada grupo não quebra por dentro; sem espaço lado a lado, o B desce INTEIRO e o Aplicar fica sempre ao lado do Buscar. */}
      <div className="flex items-end gap-1.5 shrink-0">
      <Field id="enq-from" label={t('admin.enquadres.filters.from')} className="shrink-0">
        <Input id="enq-from" className="!w-[148px]" type="date" inputSize="dense" value={from} onChange={(e) => applyDate('from', e.target.value)} onKeyDown={onEnter} onBlur={flushDate} data-testid="enquadres-filter-from" />
      </Field>
      <Field id="enq-to" label={t('admin.enquadres.filters.to')} className="shrink-0">
        <Input id="enq-to" className="!w-[148px]" type="date" inputSize="dense" value={to} onChange={(e) => applyDate('to', e.target.value)} onKeyDown={onEnter} onBlur={flushDate} data-testid="enquadres-filter-to" />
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
