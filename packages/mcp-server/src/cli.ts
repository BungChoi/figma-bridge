import { parseStrictPort } from './paths.js';

export type CliCommand =
  | { command: 'stdio' }
  | { command: 'help' }
  | { command: 'version' }
  | {
      command: 'setup';
      yes: boolean;
      skipFigmaCheck: boolean;
      port?: number;
      settingsPath?: string;
    }
  | {
      command: 'doctor';
      port?: number;
      settingsPath?: string;
      json: boolean;
    };

export class CliParseError extends Error {
  constructor(message: string) {
    super(message);
    this.name = 'CliParseError';
  }
}

export function parsePortValue(raw: string): number {
  const parsed = parseStrictPort(raw);
  if (parsed === null) {
    throw new CliParseError(`Invalid port "${raw}". Expected an integer between 1 and 65535.`);
  }
  return parsed;
}

function readFlagValue(argv: string[], index: number, flagName: string): [string, number] {
  const current = argv[index] ?? '';
  const eqIdx = current.indexOf('=');
  if (eqIdx !== -1) {
    const value = current.slice(eqIdx + 1);
    if (!value) {
      throw new CliParseError(`Flag ${flagName} requires a value.`);
    }
    return [value, index];
  }

  const next = argv[index + 1];
  if (!next || next.startsWith('-')) {
    throw new CliParseError(`Flag ${flagName} requires a value.`);
  }
  return [next, index + 1];
}

export function parseCliArgs(argv: string[]): CliCommand {
  if (argv.length === 0) {
    return { command: 'stdio' };
  }

  const first = argv[0];

  if (first === '--stdio') {
    if (argv.length > 1) {
      throw new CliParseError(`Unexpected argument "${argv[1]}" after --stdio.`);
    }
    return { command: 'stdio' };
  }

  if (first === '--help' || first === '-h' || first === 'help') {
    if (argv.length > 1) {
      throw new CliParseError(`Unexpected argument "${argv[1]}" after ${first}.`);
    }
    return { command: 'help' };
  }

  if (first === '--version' || first === '-v') {
    if (argv.length > 1) {
      throw new CliParseError(`Unexpected argument "${argv[1]}" after ${first}.`);
    }
    return { command: 'version' };
  }

  if (first === 'setup') {
    let yes = false;
    let skipFigmaCheck = false;
    let port: number | undefined;
    let settingsPath: string | undefined;

    for (let i = 1; i < argv.length; i += 1) {
      const arg = argv[i] ?? '';
      if (arg === '--help' || arg === '-h') {
        return { command: 'help' };
      }
      if (arg === '--yes' || arg === '-y') {
        yes = true;
        continue;
      }
      if (arg === '--skip-figma-check') {
        skipFigmaCheck = true;
        continue;
      }
      if (arg === '--port' || arg.startsWith('--port=')) {
        const [val, nextIdx] = readFlagValue(argv, i, '--port');
        port = parsePortValue(val);
        i = nextIdx;
        continue;
      }
      if (arg === '--settings' || arg.startsWith('--settings=')) {
        const [val, nextIdx] = readFlagValue(argv, i, '--settings');
        settingsPath = val;
        i = nextIdx;
        continue;
      }
      throw new CliParseError(`Unknown option "${arg}" for "setup".`);
    }

    return {
      command: 'setup',
      yes,
      skipFigmaCheck,
      port,
      settingsPath,
    };
  }

  if (first === 'doctor') {
    let port: number | undefined;
    let settingsPath: string | undefined;
    let json = false;

    for (let i = 1; i < argv.length; i += 1) {
      const arg = argv[i] ?? '';
      if (arg === '--help' || arg === '-h') {
        return { command: 'help' };
      }
      if (arg === '--json') {
        json = true;
        continue;
      }
      if (arg === '--port' || arg.startsWith('--port=')) {
        const [val, nextIdx] = readFlagValue(argv, i, '--port');
        port = parsePortValue(val);
        i = nextIdx;
        continue;
      }
      if (arg === '--settings' || arg.startsWith('--settings=')) {
        const [val, nextIdx] = readFlagValue(argv, i, '--settings');
        settingsPath = val;
        i = nextIdx;
        continue;
      }
      throw new CliParseError(`Unknown option "${arg}" for "doctor".`);
    }

    return {
      command: 'doctor',
      port,
      settingsPath,
      json,
    };
  }

  throw new CliParseError(`Unknown command or option "${first}". Run "figma-bridge --help" for usage.`);
}

export function formatCliHelp(): string {
  return [
    'Usage: figma-bridge [command] [options]',
    '',
    'Commands:',
    '  (default) | --stdio   Start the MCP stdio server and WebSocket bridge hub',
    '  setup                 Configure Gemini CLI (~/.gemini/settings.json) and plugin setup',
    '  doctor                Verify Node.js, Gemini CLI config, WebSocket port, and plugin files',
    '',
    'Setup options:',
    '  -y, --yes             Accept prompts non-interactively',
    '  --port <number>       Configure a custom FIGMA_BRIDGE_PORT (default: 38451)',
    '  --skip-figma-check    Skip Figma Desktop / Homebrew Cask detection',
    '  --settings <path>     Override path to Gemini CLI settings.json',
    '',
    'Doctor options:',
    '  --port <number>       Port to check (default: configured or 38451)',
    '  --settings <path>     Override path to Gemini CLI settings.json',
    '  --json                Output diagnostics as JSON',
    '',
    'General options:',
    '  -h, --help            Show this help message',
    '  -v, --version         Show version number',
  ].join('\n');
}
