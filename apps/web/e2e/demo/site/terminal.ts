import { execFile, execFileSync } from 'node:child_process';
import { promisify } from 'node:util';

/** A terminal for the clips: a real shell in tmux, and its screen as a web page a recorded window can show. */

const run = promisify(execFile);

/** Columns and rows, chosen to fill a recorded window above its caption. */
const SIZE = { columns: 104, rows: 26 };

/** The sixteen colours a program asks for by number. */
const PALETTE = [
  '#2b3a40', '#e5786d', '#8fc98a', '#e0b45c', '#7fb0e0', '#c79be0', '#6cc6d1', '#d9e3e5',
  '#7d9097', '#f29a8f', '#aee0a9', '#f0cd84', '#a3c9ef', '#dcbbee', '#94dbe4', '#ffffff',
];

const FOREGROUND = '#e3ebed';
const BACKGROUND = '#17242a';

const ESCAPE = String.fromCodePoint(27);
/** The code that starts or ends a link, with its address. */
const LINK = new RegExp(String.raw`${ESCAPE}\]8;[^${ESCAPE}]*${ESCAPE}\\`, 'g');

/** How a run of characters is drawn. */
interface Style {
  color?: string;
  background?: string;
  bold?: boolean;
  dim?: boolean;
  italic?: boolean;
  underline?: boolean;
  inverse?: boolean;
}

/** How strong a primary colour is at one of the six steps of the colour cube. */
function level(step: number): number {
  return step === 0 ? 0 : 55 + step * 40;
}

/** One of the 256 numbered colours. */
function numbered(index: number): string {
  if (index < 16) return PALETTE[index];
  if (index >= 232) return `rgb(${Array.from({ length: 3 }, () => 8 + (index - 232) * 10).join(' ')})`;
  const cube = index - 16;
  return `rgb(${level(Math.floor(cube / 36))} ${level(Math.floor(cube / 6) % 6)} ${level(cube % 6)})`;
}

/** Reads the colour that follows a 38 or 48, and takes its codes off the list. */
function extendedColour(codes: number[]): string | undefined {
  const kind = codes.shift();
  if (kind === 5) return numbered(codes.shift() ?? 0);
  if (kind === 2) return `rgb(${codes.splice(0, 3).join(' ')})`;
  return undefined;
}

/** What the codes that only switch something do. */
const SWITCHES: Readonly<Record<number, Style>> = {
  1: { bold: true },
  2: { dim: true },
  3: { italic: true },
  4: { underline: true },
  7: { inverse: true },
  22: { bold: false, dim: false },
  23: { italic: false },
  24: { underline: false },
  27: { inverse: false },
  39: { color: undefined },
  49: { background: undefined },
};

/** The first code of each run of eight colours, and where the run starts in the palette. */
const COLOUR_RUNS = [
  { first: 30, offset: 0, part: 'color' },
  { first: 90, offset: 8, part: 'color' },
  { first: 40, offset: 0, part: 'background' },
  { first: 100, offset: 8, part: 'background' },
] as const;

/** Applies one colour sequence to a style. */
function restyled(before: Style, sequence: string): Style {
  const codes = sequence === '' ? [0] : sequence.split(/[;:]/).map(Number);
  let style = { ...before };
  while (codes.length > 0) {
    const code = codes.shift() ?? 0;
    const run = COLOUR_RUNS.find(({ first }) => code >= first && code < first + 8);
    if (code === 0) style = {};
    if (code === 38) style.color = extendedColour(codes);
    if (code === 48) style.background = extendedColour(codes);
    if (run) style[run.part] = PALETTE[code - run.first + run.offset];
    style = { ...style, ...SWITCHES[code] };
  }
  return style;
}

/** A run of characters as HTML. */
function drawn(text: string, style: Style): string {
  if (text === '') return '';
  const escaped = text.replaceAll('&', '&amp;').replaceAll('<', '&lt;');
  const [color, background] = style.inverse ? [style.background ?? BACKGROUND, style.color ?? FOREGROUND] : [style.color, style.background];
  const css = [
    color && `color:${color}`,
    background && `background:${background}`,
    style.bold && 'font-weight:700',
    style.dim && 'opacity:.62',
    style.italic && 'font-style:italic',
    style.underline && 'text-decoration:underline',
  ].filter(Boolean).join(';');
  return css === '' ? escaped : `<span style="${css}">${escaped}</span>`;
}

/**
 * A terminal's screen, with its colour codes, as HTML.
 *
 * @param screen - What tmux captured.
 * @returns The lines, for a `pre`.
 */
export function screenHtml(screen: string): string {
  let style: Style = {};
  let html = '';
  // A link's address is not shown: only its text is.
  const [plain, ...pieces] = screen.replaceAll(LINK, '').split(`${ESCAPE}[`);
  html += drawn(plain, style);
  for (const piece of pieces) {
    const end = piece.search(/[A-Za-z]/);
    if (piece[end] === 'm') style = restyled(style, piece.slice(0, end));
    html += drawn(piece.slice(end + 1), style);
  }
  return html;
}

/** The page that shows the screen, and asks for it again and again. */
export const TERMINAL_PAGE = `<!doctype html><html lang="en"><meta charset="utf-8"><title>Terminal</title><style>
html,body{margin:0;height:100%;background:${BACKGROUND};overflow:hidden}
header{height:44px;display:flex;align-items:center;justify-content:center;background:#22333a;color:#a9bbc1;font:600 15px 'Inter','Noto Sans',sans-serif}
pre{margin:16px 26px;color:${FOREGROUND};font:19px/25px 'DejaVu Sans Mono',monospace}
</style><header>Terminal</header><pre></pre><script>
const screen = document.querySelector('pre');
let shown = '';
(async function draw() {
  const html = await fetch('screen').then((answer) => answer.text()).catch(() => shown);
  if (html !== shown) { shown = html; screen.innerHTML = html; }
  setTimeout(draw, 50);
})();
</script></html>`;

/** A shell in tmux, on a server of its own, so no other tmux session is touched. */
export class Terminal {
  /** @param name - Name of the tmux server. */
  constructor(private readonly name: string) {}

  /**
   * Starts the shell.
   *
   * @param directory - Where it starts.
   * @param environment - All the environment it gets: nothing of this computer's comes with it.
   */
  start(directory: string, environment: Record<string, string>): void {
    this.stop();
    const size = ['-x', String(SIZE.columns), '-y', String(SIZE.rows)];
    const everything: NodeJS.ProcessEnv = { NODE_ENV: 'production', TERM: 'xterm-256color', COLORTERM: 'truecolor', LANG: 'C.UTF-8', ...environment };
    execFileSync('tmux', ['-L', this.name, '-f', '/dev/null', 'new-session', '-d', ...size, '-c', directory, 'bash --noprofile'], { env: everything });
    for (const [option, value] of [['status', 'off'], ['default-terminal', 'tmux-256color'], ['escape-time', '0'], ['focus-events', 'on']]) this.tmux('set-option', '-g', option, value);
  }

  /** Ends the shell and everything in it. */
  stop(): void {
    try {
      execFileSync('tmux', ['-L', this.name, 'kill-server'], { stdio: 'ignore' });
    } catch {
      // It was not running.
    }
  }

  private tmux(...parameters: string[]): string {
    return execFileSync('tmux', ['-L', this.name, ...parameters], { encoding: 'utf8' });
  }

  /**
   * The text on the screen.
   *
   * @returns Its lines, without colours.
   */
  text(): string {
    return this.tmux('capture-pane', '-p');
  }

  /**
   * The screen as HTML, with the shell's cursor.
   *
   * @returns The lines, for a `pre`.
   */
  async html(): Promise<string> {
    const { stdout } = await run('tmux', ['-L', this.name, 'capture-pane', '-ep', ';', 'display-message', '-p', '#{cursor_flag} #{cursor_x} #{cursor_y}']);
    const lines = stdout.trimEnd().split('\n');
    const [visible, x, y] = (lines.pop() ?? '').split(' ').map(Number);
    if (visible === 1) lines[y] = `${(lines[y] ?? '').padEnd(x)}${ESCAPE}[7m ${ESCAPE}[0m`;
    return screenHtml(lines.join('\n'));
  }

  /**
   * Presses a key.
   *
   * @param key - The key, as tmux names it.
   */
  press(key: string): void {
    this.tmux('send-keys', key);
  }

  /**
   * Types one character.
   *
   * @param character - What to type.
   */
  put(character: string): void {
    this.tmux('send-keys', '-l', character);
  }

  /**
   * Pastes text in one go.
   *
   * @param text - What to paste.
   */
  paste(text: string): void {
    this.tmux('set-buffer', text);
    this.tmux('paste-buffer', '-p');
  }
}
