// The command palette shows "Category: Title", so a title that repeats its
// category reads "Sunday: Sunday: …". Admin-only commands stay out of the
// palette until the admin key is set.
import { readFileSync } from 'node:fs';
import { describe, expect, it } from 'vitest';

const pkg = JSON.parse(readFileSync(new URL('../package.json', import.meta.url), 'utf8'));

type Command = { command: string; title: string; category?: string };
type PaletteEntry = { command: string; when?: string };
const commands = pkg.contributes.commands as Command[];
const palette = pkg.contributes.menus.commandPalette as PaletteEntry[];

describe('extension manifest', () => {
  it('never repeats a command category inside its title', () => {
    const doubled = commands.filter(
      (c) => c.category && c.title.toLowerCase().startsWith(c.category.toLowerCase()),
    );
    expect(doubled.map((c) => `${c.category}: ${c.title}`)).toEqual([]);
  });

  it('gives every command a distinct palette name', () => {
    const names = commands.map((c) => `${c.category ?? ''}: ${c.title}`);
    expect(names.filter((n, i) => names.indexOf(n) !== i)).toEqual([]);
  });

  it('hides admin commands unless the admin key is set', () => {
    const admin = palette.filter((m) => m.command.startsWith('sunday.admin.'));
    expect(admin.length).toBeGreaterThan(0);
    for (const m of admin) expect(m.when).toBe('config.sunday.admin.key');
  });
});
