import { describe, expect, it } from 'vitest';
import { ToolRegistry } from './registry.js';
import type { Tool } from './types.js';

function tool(name: string): Tool {
  return {
    definition: { name, description: name, parameters: { type: 'object', properties: {} } },
    run: async () => ({ ok: true, output: name }),
  } as unknown as Tool;
}

describe('ToolRegistry.unregister', () => {
  it('removes a tool so it can no longer be looked up or called', () => {
    const r = new ToolRegistry();
    r.register(tool('mcp_a'));
    expect(r.unregister('mcp_a')).toBe(true);
    expect(() => r.get('mcp_a')).toThrow(/unknown tool/);
  });

  it('returns false for a name that was never registered', () => {
    expect(new ToolRegistry().unregister('nope')).toBe(false);
  });

  it('lets the same name be registered again after removal', () => {
    const r = new ToolRegistry();
    r.register(tool('mcp_a'));
    r.unregister('mcp_a');
    expect(() => r.register(tool('mcp_a'))).not.toThrow();
  });
});
