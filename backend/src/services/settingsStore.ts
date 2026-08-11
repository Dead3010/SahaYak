// Tiny file-backed settings store for runtime toggles that must survive restarts
// (no DB migration needed). Currently holds the global "auto-reply" switch that gates
// every automatic customer-facing reply (KB answers, acknowledgements, greetings).

import fs from 'fs';
import path from 'path';

const FILE = path.join(process.cwd(), '.app-settings.json');

export interface AppSettings {
  autoReply: boolean;
}

const DEFAULTS: AppSettings = { autoReply: true };

function read(): AppSettings {
  try {
    return { ...DEFAULTS, ...JSON.parse(fs.readFileSync(FILE, 'utf8')) };
  } catch {
    return { ...DEFAULTS };
  }
}

function write(settings: AppSettings): void {
  try {
    fs.writeFileSync(FILE, JSON.stringify(settings, null, 2));
  } catch (err) {
    console.error('[Settings] Failed to persist settings:', err instanceof Error ? err.message : err);
  }
}

export function getAppSettings(): AppSettings {
  return read();
}

export function isAutoReplyEnabled(): boolean {
  return read().autoReply;
}

export function setAutoReplyEnabled(enabled: boolean): AppSettings {
  const settings = read();
  settings.autoReply = enabled;
  write(settings);
  return settings;
}
