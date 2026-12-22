import { useState } from 'react';
import { useNavigate } from 'react-router-dom';
import { useTranslation } from 'react-i18next';
import { AlertCircle, CheckCircle2, ChevronDown, ChevronRight } from 'lucide-react';
import { Button } from '@presentation/components/atoms/Button';
import { Heading } from '@presentation/components/atoms/Heading';
import { Text } from '@presentation/components/atoms/Text';
import { destinationFor, buildProfileUrl } from '@presentation/utils/incompleteFieldDestinations';
import { requiredDocTypesFor } from '@presentation/utils/workerDocumentPolicy';
import { buildPendingRows, REGISTRATION_TAB_ORDER, type PendingRow } from '@presentation/utils/pendingRows';
import { AntecedentesHelpExpandable } from '@presentation/components/molecules/AntecedentesHelpExpandable';

interface PendingTasksCardProps {
  /**
   * `missingFields` do `GET /api/workers/me` — SEMPRE do servidor, nunca
   * recalculado aqui (F1/DD1). `[]` some com o card (chamador decide não
   * renderizar; este componente também se protege sozinho, ver abaixo).
   */
  missingFields: string[];
  profession?: string | null;
  /**
   * País da worker (`WorkerProgressResponse.country`, Fase 3/DD4) — só
   * gateia a ajuda "¿No lo tenés? Cómo sacarlo" do antecedentes, que é um
   * trâmite ARGENTINO (F12). Sem esta prop (chamador não informou), a ajuda
   * fica ESCONDIDA — fail-closed, nunca presume Argentina.
   */
  country?: string | null;
  className?: string;
}

interface TaskRow {
  key: string;
  label: string;
  actionLabel: string;
  url: string;
  /** Campos que faltam nesta aba (só linha de registro; documento é a própria linha). */
  fields?: Array<{ token: string; label: string }>;
  /** Fase 3/DD4 — só `true` na linha do `doc_criminal_record`, país AR. */
  showAntecedentesHelp?: boolean;
}

/** More fields than this fold behind the row label, so a nearly empty registration keeps the home short (F06). */
const FOLD_FIELDS_ABOVE = 3;

function PendingRowView({ row }: { row: TaskRow }): JSX.Element {
  const { t } = useTranslation();
  const navigate = useNavigate();
  const [open, setOpen] = useState(false);
  const fields = row.fields ?? [];
  const folds = fields.length > FOLD_FIELDS_ABOVE;
  const listId = `pending-fields-${row.key}`;

  return (
    <div data-testid="pending-task-row" className="rounded-lg border border-amber-200 bg-amber-50 px-3 py-2">
      <div className="flex items-center gap-2">
        <AlertCircle className="w-4 h-4 text-amber-600 shrink-0" />
        {folds ? (
          <button
            type="button"
            data-testid="pending-task-fields-toggle"
            aria-expanded={open}
            aria-controls={listId}
            aria-label={t('profile.pendingTasks.toggleFields', { label: row.label, count: fields.length })}
            onClick={() => setOpen((v) => !v)}
            className="flex min-h-[44px] min-w-0 flex-1 items-center gap-1 text-left focus:outline-none focus:ring-2 focus:ring-neutral-400 rounded"
          >
            <Text as="span" size="sm" weight="medium" color="inherit" className="text-amber-900">
              {row.label}
            </Text>
            <Text as="span" size="xs" weight="medium" color="inherit" className="rounded-full bg-white px-2 text-neutral-800">
              {fields.length}
            </Text>
            <ChevronDown className={`w-4 h-4 shrink-0 text-neutral-600 transition-transform ${open ? 'rotate-180' : ''}`} />
          </button>
        ) : (
          <Text as="span" size="sm" weight="medium" color="inherit" className="min-w-0 flex-1 text-amber-900">
            {row.label}
          </Text>
        )}
        <Button
          type="button"
          variant="primary"
          size="sm"
          className="min-h-[44px]"
          aria-label={`${row.actionLabel} — ${row.label}`}
          onClick={() => navigate(row.url)}
        >
          {row.actionLabel}
        </Button>
      </div>
      {fields.length > 0 && (
        // Spec 131 (F04/F06/F10): one neutral 44 px button per missing field. Folded lists stay in the DOM (`hidden` class: Tailwind `flex` would beat the HTML attribute).
        <ul id={listId} className={`mt-2 flex-wrap gap-1.5 ${folds && !open ? 'hidden' : 'flex'}`} data-testid="pending-task-fields">
          {fields.map((field) => (
            <li key={field.token} className="max-w-full">
              <button
                type="button"
                data-testid={`missing-field-${field.token}`}
                aria-label={t('publicVacancy.incompleteModal.goToField', { field: field.label })}
                onClick={() => navigate(buildProfileUrl(destinationFor(field.token)))}
                className="inline-flex min-h-[44px] max-w-full items-center gap-1 rounded-full border border-neutral-300 bg-white px-3 text-left transition-colors hover:bg-neutral-100 focus:outline-none focus:ring-2 focus:ring-neutral-400"
              >
                <Text as="span" size="xs" weight="medium" color="inherit" className="text-neutral-800">
                  {field.label}
                </Text>
                <ChevronRight className="w-3.5 h-3.5 text-neutral-600 shrink-0" />
              </button>
            </li>
          ))}
        </ul>
      )}
    </div>
  );
}

/**
 * Lista de tarefas da home (Fase 2, DD2/DD3) — substitui o
 * `ProfileCompletionCard`. Uma linha por pendência: registro AGRUPADO por
 * aba (general/address/availability), documento como linha própria por
 * `doc_*` — na ordem da POLÍTICA DE PARIDADE COM O PORTÃO
 * (`workerDocumentPolicy.requiredDocTypesFor`, NULL/'' tratado como AT,
 * igual ao SQL gate e ao `BlockedApplicationRepository.expandDocumentToken`
 * do backend — NÃO `workerDocumentRequirements.ts`, que diverge de
 * propósito pra outro consumidor). Botão de cada linha leva direto ao
 * destino (`incompleteFieldDestinations` — sem segundo mapa
 * token→destino).
 *
 * Achado do gate (BLOCKER 1, 11/09): N (título) e "X de Y" tinham UNIDADES
 * DIFERENTES — N contava `missingFields.length` (tokens crus; 2 campos na
 * mesma aba contavam 2, mas só geravam 1 linha) enquanto X/Y usavam um
 * total FIXO (3 + docs exigidos). Um cadastro novo mostrava "Te falta 18
 * pasos" com 5 botões na tela. Agora as duas contas usam a MESMA unidade —
 * a LINHA renderizada (`rows.length`) — e Y é derivado delas, não fixo.
 *
 * `worker_documents` cru (BLOCKER 1b — fallback da Fase 1 quando a
 * expansão por documento falha): vira UMA linha genérica "Documentos" e
 * NENHUM documento entra no recolhido — marcar `doc_*` como concluído sem
 * saber quais é a mesma classe de erro que este componente existe pra
 * consertar (a home mentindo sobre o que falta).
 *
 * `data-clarity-mask="True"` no contêiner das linhas: nomeia o que falta no
 * cadastro da pessoa (parecer do lex, condição C12 — mesma régua do
 * `IncompleteRegistrationModal`).
 *
 * 🔒 Achado do gate (11/09, defeito já na stage desde a Fase 2): "Ya
 * completaste X de Y" e o recolhido de concluídos usavam `color="muted"`
 * do atom `Text`, que mapeia pra `rgba(115, 115, 115, 0.5)` na paleta
 * desta casa (`tailwind.config.js`) — 1,96:1 sobre branco, abaixo do
 * mínimo WCAG AA (4,5:1). `secondary` (`gray-800` = `#737373`, opaco,
 * 4,74:1) resolve sem pesar visualmente o texto de apoio.
 *
 * Fase 4/DD5: a montagem das linhas saiu daqui pra `buildPendingRows`
 * (`presentation/utils/pendingRows.ts`) — função PURA, sem `t()`/JSX —
 * porque o rótulo do botão "Postularse" no card da vaga
 * (`JobsEmbeddedSection`) precisa do MESMO N que esta lista mostra.
 * Correção b do orquestrador (11/09): sem essa extração, o botão e a
 * lista contavam cada um por conta própria — a mesma classe de bug que os
 * gates das fases 2/3 encontraram AQUI DENTRO (entre o título e o "X de
 * Y"), agora entre dois COMPONENTES.
 */
export function PendingTasksCard({
  missingFields,
  profession,
  country,
  className = '',
}: PendingTasksCardProps): JSX.Element | null {
  const { t } = useTranslation();

  /** Nome legível de um token doc_* (ex.: doc_resume_cv → "Currículum vitae"). */
  const docLabel = (token: string): string =>
    t(`publicVacancy.incompleteModal.fields.${token}`, { defaultValue: token });

  if (missingFields.length === 0) return null;

  const pendingRows: PendingRow[] = buildPendingRows(missingFields, profession);

  const pendingTabsSet = new Set(
    pendingRows.filter((row) => row.kind === 'registration').map((row) => row.tab!),
  );
  const hasGenericDocToken = pendingRows.some((row) => row.kind === 'document-generic');
  const pendingDocTokensSet = new Set(
    pendingRows.filter((row) => row.kind === 'document').map((row) => row.token!),
  );

  // Spec 131 (F04): o botão de cada linha leva ao 1º campo que falta nela (aba + focus), não só à aba.
  const urlOf = (row: PendingRow): string => buildProfileUrl(destinationFor(row.firstToken));

  const rows: TaskRow[] = pendingRows.map((row) => {
    if (row.kind === 'registration') {
      const label = t(`profile.tabs.${row.tab}`);
      return {
        key: row.key,
        label,
        actionLabel: t('profile.pendingTasks.completeAction'),
        url: urlOf(row),
        // Spec 131 (F06): a lista por campo vive dentro da linha; rótulo igual ao da aba não repete.
        fields: row.tokens.map((token) => ({ token, label: docLabel(token) })).filter((field) => field.label !== label),
      };
    }
    if (row.kind === 'document-generic') {
      return {
        key: row.key,
        label: t('profile.tabs.documents'),
        actionLabel: t('profile.pendingTasks.uploadAction'),
        url: urlOf(row),
      };
    }
    // row.kind === 'document'
    return {
      key: row.key,
      label: docLabel(row.token!),
      actionLabel: t('profile.pendingTasks.uploadAction'),
      url: urlOf(row),
      // Fase 3/DD4: só o item ESPECÍFICO `doc_criminal_record` (nunca o
      // fallback genérico — ali não dá pra saber se antecedentes é o que
      // falta), e só Argentina (F12: trâmite argentino). `country` sem
      // valor = ajuda escondida (fail-closed).
      showAntecedentesHelp: row.token === 'doc_criminal_record' && country === 'AR',
    };
  });

  // Documentos obrigatórios pela política de PARIDADE COM O PORTÃO — NULL/''
  // vira AT (4 docs), igual ao SQL gate — usados só pra saber quais estão
  // COMPLETOS (o pendente já veio pronto de `buildPendingRows`).
  const requiredDocTokens = requiredDocTypesFor(profession).map((docType) => `doc_${docType}`);

  const completedRegistrationLabels = REGISTRATION_TAB_ORDER.filter((tab) => !pendingTabsSet.has(tab)).map(
    (tab) => t(`profile.tabs.${tab}`),
  );
  const completedDocLabels = hasGenericDocToken
    ? []
    : requiredDocTokens.filter((token) => !pendingDocTokensSet.has(token)).map(docLabel);
  const completedLabels = [...completedRegistrationLabels, ...completedDocLabels];

  // N (título) e Y (denominador) usam a MESMA unidade — a linha renderizada
  // (rows.length) — pra nunca mais divergir do que a pessoa vê na tela.
  const pendingCount = rows.length;
  const completedCount = completedLabels.length;
  const total = pendingCount + completedCount;

  return (
    <div
      data-testid="pending-tasks-card"
      className={`w-full bg-white border-2 border-purple-100 rounded-2xl p-4 sm:p-6 shadow-sm ${className}`}
    >
      <Heading level={2} color="primary" className="text-base sm:text-xl mb-1" as="h2">
        {t('profile.pendingTasks.title', { count: pendingCount })}
      </Heading>
      <Text size="sm" color="secondary" className="mb-4" data-testid="pending-tasks-progress">
        {t('profile.pendingTasks.completedOf', { done: completedCount, total })}
      </Text>

      <div className="flex flex-col gap-2" data-testid="pending-tasks-rows" data-clarity-mask="True">
        {rows.map((row) => (
          <div key={row.key}>
            <PendingRowView row={row} />
            {row.showAntecedentesHelp && <AntecedentesHelpExpandable className="mt-1 pl-1" />}
          </div>
        ))}

        {completedLabels.length > 0 && (
          <div className="flex items-center gap-2 px-3 py-1" data-testid="pending-tasks-completed">
            <CheckCircle2 className="w-4 h-4 text-green-500 shrink-0" />
            {/*
              Achado do gate (11/09, rodada 2): o testid de CONTRASTE tem
              de ficar no elemento que carrega a classe de cor. O `<div>`
              acima não define `color` nenhuma — sem esse testid AQUI, uma
              medição em `pending-tasks-completed` lê o preto HERDADO
              (~21:1) e nunca vê o cinza real deste `<Text>`.
            */}
            <Text as="span" size="sm" color="secondary" data-testid="pending-tasks-completed-text">
              {completedLabels.join(' · ')}
            </Text>
          </div>
        )}
      </div>
    </div>
  );
}
