/**
 * backfill-134-case-groups.ts: creates and fills the case chat group of the patients that already existed (spec 134, phase 12, F12-09).
 * The rule is `SyncPatientChatGroupUseCase`, the one the event handler runs; this file only picks patients and counts.
 *
 * Usage (dry run is the default):
 *   npx ts-node --files -r tsconfig-paths/register scripts/backfill-134-case-groups.ts [--country AR] [--limit 5] [--batch-size 50] [--apply]
 *
 * Dry run swaps chat-service for a port that only records the orders, so it sends no request at all. chat-service has no read by
 * `external_ref`, so without a POST it cannot be known which groups exist: `added_at_most` assumes every group is empty.
 *
 * Output: counts only. A patient uuid appears only in a failure line.
 */
import { patientRefOf } from '@modules/case/domain/patientRef';
import { googleIdTokenHeaders, type IdTokenHeaders } from '@modules/case/infrastructure/HttpPresenceReader';
import type { ChatGroupReaderPort, ChatOrdersPort, SyncCandidatesPort } from '@modules/chat-group/application/ports/ChatGroupPorts';
import { refusedOrders, SyncPatientChatGroupUseCase } from '@modules/chat-group/application/SyncPatientChatGroupUseCase';
import { HttpChatOrders } from '@modules/chat-group/infrastructure/HttpChatOrders';
import { PgChatGroupReader } from '@modules/chat-group/infrastructure/PgChatGroupReader';
import { DatabaseConnection } from '@shared/database/DatabaseConnection';
import { withSystemDbContext } from '@shared/database/requestDbSession';
import { COUNTRY_TIMEZONE_MAP } from '@shared/locale/CountryTimezone';

const JOB = 'job:backfill-134-case-groups';
const DEFAULT_BATCH_SIZE = 50;
const COUNTRIES = Object.keys(COUNTRY_TIMEZONE_MAP);
const USAGE = `usage: backfill-134-case-groups [--apply] [--country ${COUNTRIES.join('|')}] [--limit N] [--batch-size N]`;

export interface BackfillDeps {
  reader: ChatGroupReaderPort & SyncCandidatesPort;
  env: NodeJS.ProcessEnv;
  idToken?: IdTokenHeaders;
  print: (line: string) => void;
}

interface Args {
  apply: boolean;
  countries: string[];
  limit: number;
  batchSize: number;
}

/** An unknown or incomplete flag is refused: a mistyped `--limit` must not turn a careful `--apply` into a full one. */
function parseArgs(argv: readonly string[]): Args {
  const args: Args = { apply: false, countries: COUNTRIES, limit: Infinity, batchSize: DEFAULT_BATCH_SIZE };
  const positive = (value: string | undefined): number => {
    if (!/^[1-9]\d*$/.test(value ?? '')) throw new Error(USAGE);
    return Number(value);
  };
  for (let i = 0; i < argv.length; i++) {
    if (argv[i] === '--apply') args.apply = true;
    else if (argv[i] === '--limit') args.limit = positive(argv[++i]);
    else if (argv[i] === '--batch-size') args.batchSize = positive(argv[++i]);
    else if (argv[i] === '--country' && COUNTRIES.includes(argv[i + 1])) args.countries = [argv[++i]];
    else throw new Error(USAGE);
  }
  return args;
}

/** The dry run: every order is accepted and goes nowhere. */
const recordingOrders: ChatOrdersPort = {
  createCaseGroup: async () => ({ conversationId: 'dry-run', alreadyExisted: false }),
  reopen: async () => {},
  close: async () => {},
  listParticipants: async () => [],
  addParticipant: async () => {},
  removeParticipant: async () => {},
};

function httpOrders({ env, idToken }: BackfillDeps): ChatOrdersPort {
  const baseUrl = env.CHAT_SERVICE_URL;
  if (!baseUrl) throw new Error('CHAT_SERVICE_URL is required with --apply');
  return new HttpChatOrders({ baseUrl, idToken: idToken ?? googleIdTokenHeaders() });
}

/** Counts the groups that did not exist (`SyncCounts` does not say it). */
function countingCreations(orders: ChatOrdersPort, onCreated: () => void): ChatOrdersPort {
  return {
    createCaseGroup: async (externalRef) => {
      const group = await orders.createCaseGroup(externalRef);
      if (!group.alreadyExisted) onCreated();
      return group;
    },
    reopen: (id) => orders.reopen(id),
    close: (id) => orders.close(id),
    listParticipants: (id) => orders.listParticipants(id),
    addParticipant: (id, personId, role) => orders.addParticipant(id, personId, role),
    removeParticipant: (id, personId) => orders.removeParticipant(id, personId),
  };
}

/** Only the adapter's and the use case's messages are known to carry no id; a database message can quote values. */
function reasonOf(err: unknown): string {
  const { message, code, name } = err as Error & { code?: string };
  return /^chat(-service| group sync)/.test(message) ? message : `${name}${code ? ` ${code}` : ''}`;
}

/** Answers the exit code: 0 only when no patient failed. */
export async function runBackfill(argv: readonly string[], deps: BackfillDeps): Promise<number> {
  const args = parseArgs(argv);
  const mode = args.apply ? 'apply' : 'dry-run';
  const total = { created: 0, added: 0, removed: 0, without_login: 0, failures: 0 };
  const orders = countingCreations(args.apply ? httpOrders(deps) : recordingOrders, () => total.created++);
  const sync = new SyncPatientChatGroupUseCase(deps.reader, orders);

  return withSystemDbContext(JOB, async () => {
    const candidates: string[] = [];
    for (const country of args.countries) candidates.push(...(await deps.reader.listSyncCandidates(country)));
    const patientIds = candidates.slice(0, args.limit);
    deps.print(`mode=${mode} countries=${args.countries.join(',')} patients=${patientIds.length} batch_size=${args.batchSize}`);

    for (let start = 0; start < patientIds.length; start += args.batchSize) {
      const batch = patientIds.slice(start, start + args.batchSize);
      for (const patientId of batch) {
        try {
          const counts = await sync.execute(patientId);
          total.added += counts.added;
          total.removed += counts.removed;
          total.without_login += counts.without_login;
          if (counts.failed > 0) throw refusedOrders(counts);
        } catch (err) {
          total.failures++;
          deps.print(`failure patient=${patientId} reason=${reasonOf(err)}`);
        }
      }
      deps.print(`progress visited=${start + batch.length}/${patientIds.length} failures=${total.failures}`);
    }

    const changes = args.apply
      ? `created=${total.created} added=${total.added} removed=${total.removed}`
      : `groups_unknown_until_apply=${total.created} added_at_most=${total.added} removed=unknown_until_apply`;
    deps.print(`${mode}: patients=${patientIds.length} ${changes} without_login=${total.without_login} failures=${total.failures}`);
    return total.failures > 0 ? 1 : 0;
  });
}

async function main(): Promise<void> {
  const pool = DatabaseConnection.getInstance().getPool();
  try {
    process.exitCode = await runBackfill(process.argv.slice(2), {
      reader: new PgChatGroupReader(pool),
      env: process.env,
      print: (line) => console.log(line),
    });
  } finally {
    await DatabaseConnection.getInstance().close();
  }
}

if (require.main === module) {
  main().catch((err) => {
    console.error(err instanceof Error ? err.message : String(err));
    process.exit(1);
  });
}
