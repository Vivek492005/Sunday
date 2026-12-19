import { describe, expect, it } from 'vitest';
import { approvalAsk, deniedTool, isToolName, resultText } from './toolApproval.js';

const DENIAL = "Policy denied tool call 'run_terminal': tool 'run_terminal' is dangerous (risk class M) and requires explicit user approval before it can run";

describe('deniedTool', () => {
  it('finds the tool in a policy denial, as text or as text parts', () => {
    expect(deniedTool(DENIAL)).toBe('run_terminal');
    expect(deniedTool([{ type: 'text', text: DENIAL }])).toBe('run_terminal');
  });
  it('ignores other errors and denials that are not about approval', () => {
    expect(deniedTool('command failed with exit code 1')).toBeNull();
    expect(deniedTool("Policy denied tool call 'write_file': path is outside the workspace")).toBeNull();
    expect(deniedTool(undefined)).toBeNull();
    expect(resultText([{ type: 'image', data: 'x' }])).toBe('');
  });
});

describe('approvalAsk', () => {
  it('says what the tool does in words and shortens a long detail', () => {
    expect(approvalAsk('run_terminal', ' {"command":"git status"} ')).toEqual({
      tool: 'run_terminal', what: 'run commands in the terminal', detail: '{"command":"git status"}',
    });
    expect(approvalAsk('github.create_issue').what).toBe('use the tool "github.create_issue"');
    expect(approvalAsk('remember', 'x'.repeat(300)).detail).toHaveLength(158);
    expect(approvalAsk('remember')).not.toHaveProperty('detail');
  });
});

describe('isToolName', () => {
  it('accepts tool names and rejects anything else', () => {
    expect(isToolName('run_terminal')).toBe(true);
    expect(isToolName('mcp:server/tool-1')).toBe(true);
    expect(isToolName('a b')).toBe(false);
    expect(isToolName("x'; rm")).toBe(false);
    expect(isToolName('')).toBe(false);
    expect(isToolName(42)).toBe(false);
  });
});
