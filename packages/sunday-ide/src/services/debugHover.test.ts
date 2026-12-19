import { describe, expect, it } from 'vitest';
import { hoverExpression, hoverValueText } from './debugHover';

describe('hoverExpression', () => {
  const line = '  total = total + items[i].price * qty.value;';
  it('evaluates the hovered name', () => {
    expect(hoverExpression(line, 4)).toEqual({ expression: 'total', startColumn: 3, endColumn: 8 });
  });
  it('includes the member chain before the hovered name, not after', () => {
    const col = line.indexOf('value') + 2;
    expect(hoverExpression(line, col)?.expression).toBe('qty.value');
    expect(hoverExpression(line, line.indexOf('qty') + 1)?.expression).toBe('qty');
  });
  it('skips keywords, operators and empty space', () => {
    expect(hoverExpression('  const x = 1', 4)).toBeNull();
    expect(hoverExpression('for i in range(3):', 2)).toBeNull();
    expect(hoverExpression('a = b', 3)).toBeNull();
    expect(hoverExpression('', 1)).toBeNull();
  });
  it('works for Python names', () => {
    expect(hoverExpression('    total += i * 2', 6)?.expression).toBe('total');
    expect(hoverExpression('self.count = 0', 7)?.expression).toBe('self.count');
  });
});

describe('hoverValueText', () => {
  it('shows name = value and cuts long values', () => {
    expect(hoverValueText('total', '6')).toBe('total = 6');
    expect(hoverValueText('s', 'x'.repeat(500))).toHaveLength(4 + 400);
  });
});
