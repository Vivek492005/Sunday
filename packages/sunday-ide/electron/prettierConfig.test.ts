import { describe, expect, it } from 'vitest';
import { classifyPrettierConfig, configPlugins, looksLikeSettings, pluginsReason } from './prettierConfig.js';

describe('classifyPrettierConfig', () => {
  it('treats script configs as code, whatever they contain', () => {
    for (const name of [
      '.prettierrc.js',
      '.prettierrc.cjs',
      '.prettierrc.mjs',
      '.prettierrc.ts',
      'prettier.config.js',
      'prettier.config.mts',
    ]) {
      expect(classifyPrettierConfig(`/p/${name}`, 'export default {}'), name).toEqual({
        runsCode: true,
        reason: `config ${name} is a script`,
      });
    }
  });

  it('reads JSON, YAML and TOML settings as data', () => {
    expect(classifyPrettierConfig('/p/.prettierrc', '{ "semi": false }')).toEqual({ runsCode: false });
    expect(classifyPrettierConfig('/p/.prettierrc', '# style\nsemi: false\nsingleQuote: true\n')).toEqual({ runsCode: false });
    expect(classifyPrettierConfig('/p/.prettierrc.json', '\uFEFF{\n  "tabWidth": 4\n}')).toEqual({ runsCode: false });
    expect(classifyPrettierConfig('/p/.prettierrc.yaml', '---\n"printWidth": 100\n')).toEqual({ runsCode: false });
    expect(classifyPrettierConfig('/p/.prettierrc.toml', '"@company/config"')).toEqual({ runsCode: false });
    expect(classifyPrettierConfig('C:\\p\\.prettierrc.yml', '')).toEqual({ runsCode: false });
  });

  it('treats a config that is only a package name as code (Prettier imports it)', () => {
    expect(classifyPrettierConfig('/p/.prettierrc', '"@company/prettier-config"\n')).toEqual({
      runsCode: true,
      reason: 'uses the shared config "@company/prettier-config"',
    });
    expect(classifyPrettierConfig('/p/.prettierrc.yaml', '# shared\n@company/prettier-config\n')).toEqual({
      runsCode: true,
      reason: 'uses the shared config "@company/prettier-config"',
    });
    expect(classifyPrettierConfig('/p/.prettierrc.json', '"./config/prettier.js"')).toMatchObject({ runsCode: true });
    // Not recognisable as settings: asked about, to be safe.
    expect(classifyPrettierConfig('/p/.prettierrc', '- a\n- b\n')).toMatchObject({ runsCode: true });
  });

  it('checks the "prettier" key of package.json and package.yaml', () => {
    expect(classifyPrettierConfig('/p/package.json', '{"prettier":{"semi":false}}')).toEqual({ runsCode: false });
    expect(classifyPrettierConfig('/p/package.json', '{"name":"x","prettier":"@acme/style"}')).toEqual({
      runsCode: true,
      reason: 'uses the shared config "@acme/style"',
    });
    expect(classifyPrettierConfig('/p/package.yaml', 'name: x\nprettier: "@acme/style"\n')).toEqual({
      runsCode: true,
      reason: 'uses the shared config "@acme/style"',
    });
    expect(classifyPrettierConfig('/p/package.yaml', 'name: x\nprettier:\n  semi: false\n')).toEqual({ runsCode: false });
  });

  it('asks about config names it does not know', () => {
    expect(classifyPrettierConfig('/p/.prettierrc.cts2', '{}')).toEqual({ runsCode: true, reason: 'config .prettierrc.cts2 may run code' });
  });
});

describe('looksLikeSettings', () => {
  it('knows mappings from scalars', () => {
    expect(looksLikeSettings('semi: false')).toBe(true);
    expect(looksLikeSettings("'semi': false")).toBe(true);
    expect(looksLikeSettings('overrides:\n  - files: "*.md"')).toBe(true);
    expect(looksLikeSettings('{semi: false}')).toBe(true);
    expect(looksLikeSettings('https://example.com/config')).toBe(false);
    expect(looksLikeSettings('>\n  @company/config')).toBe(false);
  });
});

describe('configPlugins and pluginsReason', () => {
  it('lists plugin names', () => {
    expect(configPlugins({ plugins: ['prettier-plugin-tailwindcss', ''] })).toEqual(['prettier-plugin-tailwindcss']);
    expect(configPlugins({ plugins: [{ parsers: {} }] })).toEqual(['a plugin object']);
    expect(configPlugins({ semi: false })).toEqual([]);
    expect(configPlugins(null)).toEqual([]);
  });

  it('names them in a short sentence', () => {
    expect(pluginsReason(['a'])).toBe('loads the plugin "a"');
    expect(pluginsReason(['a', 'b'])).toBe('loads the plugins "a" and "b"');
    expect(pluginsReason(['a', 'b', 'c'])).toBe('loads the plugins "a", "b" and "c"');
    expect(pluginsReason(['a', 'b', 'c', 'd'])).toBe('loads the plugins "a", "b" and 2 more');
  });
});
