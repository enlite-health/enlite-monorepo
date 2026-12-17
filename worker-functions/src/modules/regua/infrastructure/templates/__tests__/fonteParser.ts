// Lê tests/fixtures/regua-fonte.md (cópia byte a byte de specs/123-regua-de-comunicacao/fonte/) e devolve os blocos `###`
// de mensagem. Só teste usa isto: o catálogo NÃO é gerado daqui (seria circular) — é comparado contra isto.
import * as fs from 'fs';
import * as path from 'path';

export type FonteLang = 'pt-BR' | 'es-AR';
export type FonteView = { subject?: string; lines: string[]; buttons: string[] };
export type FonteBlock = {
  heading: string;
  regua: number;
  stepCode: string;
  medium: 'WHATSAPP' | 'EMAIL';
  variant: 'NONE' | 'A' | 'B' | 'URGENT' | 'MULTI';
  langs: Partial<Record<FonteLang, FonteView>>;
};

export const FONTE_PATH = path.resolve(__dirname, '../../../../../../tests/fixtures/regua-fonte.md');

const LANG_MARKERS: Record<string, FonteLang> = {
  '**Português (Brasil)**': 'pt-BR',
  '**Español (Argentina)**': 'es-AR',
};

function stepOf(heading: string): string {
  const raw = heading.split(' · ')[0].trim();
  if (raw === 'S4') return /24 h/.test(heading) ? 'S4_24H' : 'S4_15M';
  return raw.replace('-', '_').toUpperCase();
}

function variantOf(heading: string): FonteBlock['variant'] {
  const ab = heading.match(/variante ([AB])\b/);
  if (ab) return ab[1] as 'A' | 'B';
  if (/vaga urgente/.test(heading)) return 'URGENT';
  if (/2 ou mais vagas/.test(heading)) return 'MULTI';
  return 'NONE';
}

// Linha de mensagem: `entre crases` (literal) ou texto solto com escapes do Markdown (\! \* \+).
function cleanLine(raw: string): string | null {
  const t = raw.trim();
  if (!t) return null;
  if (t.startsWith('`') && t.endsWith('`')) return t.slice(1, -1);
  if (/^\*[^*\\].*\*$/.test(t)) return null; // nota em itálico entre blocos, não é mensagem
  return t.replace(/\\([!*+_>#.[\]-])/g, '$1');
}

const BUTTON_LINE = /^(\[[^\]]+\]\s*)+$/;

function toView(lines: string[], medium: 'WHATSAPP' | 'EMAIL'): FonteView {
  if (medium === 'EMAIL') {
    const [first, ...rest] = lines;
    return { subject: first.replace(/^(Assunto|Asunto): /, ''), lines: rest, buttons: [] };
  }
  const last = lines[lines.length - 1];
  if (last && BUTTON_LINE.test(last)) {
    const buttons = [...last.matchAll(/\[([^\]]+)\]/g)].map((m) => m[1]);
    return { lines: lines.slice(0, -1), buttons };
  }
  return { lines, buttons: [] };
}

export function parseFonte(file: string = FONTE_PATH): { headings: number; blocks: FonteBlock[] } {
  const rows = fs.readFileSync(file, 'utf8').split('\n');
  let headings = 0;
  let regua = 0;
  const blocks: FonteBlock[] = [];
  let cur: { block: FonteBlock; lang?: FonteLang; lines: Record<string, string[]> } | null = null;
  const close = () => {
    if (!cur) return;
    for (const [lang, lines] of Object.entries(cur.lines)) {
      cur.block.langs[lang as FonteLang] = toView(lines, cur.block.medium);
    }
    blocks.push(cur.block);
    cur = null;
  };
  for (const row of rows) {
    const reguaMatch = row.match(/^## \*\*Régua (\d+)/);
    if (reguaMatch) { close(); regua = Number(reguaMatch[1]); continue; }
    if (row.startsWith('### ')) {
      close();
      headings++;
      const heading = row.replace(/^### /, '').replace(/\*\*/g, '').trim();
      if (!regua || !/ — /.test(heading)) continue; // "### " vazio e "FLUXO DO PROCESSO" não são mensagem
      const medium = /—\s*E-mail/.test(heading) ? 'EMAIL' : 'WHATSAPP';
      cur = { block: { heading, regua, stepCode: stepOf(heading), medium, variant: variantOf(heading), langs: {} }, lines: {} };
      continue;
    }
    if (!cur) continue;
    const marker = LANG_MARKERS[row.trim()];
    if (marker) { cur.lang = marker; cur.lines[marker] = []; continue; }
    const line = cleanLine(row);
    if (cur.lang && line !== null) cur.lines[cur.lang].push(line);
  }
  close();
  return { headings, blocks };
}
