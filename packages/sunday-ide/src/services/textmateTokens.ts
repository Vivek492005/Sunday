/**
 * TextMate grammars from extensions, tokenized with VS Code's own engine
 * (vscode-textmate, MIT) on the Oniguruma regex library compiled to
 * WebAssembly (vscode-oniguruma, MIT). This is how VS Code colours languages
 * that extensions add.
 *
 * No Monaco import: `tokensProvider` returns an object with the shape
 * monaco.languages.setTokensProvider takes, so this file runs under vitest
 * with the real onig.wasm.
 */
import * as oniguruma from 'vscode-oniguruma';
import { INITIAL, parseRawGrammar, Registry } from 'vscode-textmate';
import type { IGrammar, IOnigLib, IRawGrammar, StateStack } from 'vscode-textmate';
import { tokenScope } from './extensionLanguages';

/** A grammar file an extension contributes (see ContributedGrammar). */
export interface GrammarSource {
  /** The language it colours, or null for one that is only embedded or injected. */
  language: string | null;
  scopeName: string;
  /** Decides the format: .json is JSON, anything else is a plist. */
  fileName: string;
  content: string;
  /** Scopes this grammar injects itself into. */
  injectTo: string[];
}

let onigReady: Promise<IOnigLib> | null = null;

/**
 * Loads the Oniguruma WebAssembly once per page. vscode-oniguruma allows a
 * single loadWASM, so later calls share the first promise; a failed load is
 * forgotten so a later call can try again.
 */
export function loadOnig(wasm: () => Promise<ArrayBuffer | Uint8Array>): Promise<IOnigLib> {
  if (!onigReady) {
    onigReady = (async () => {
      const bytes = await wasm();
      await oniguruma.loadWASM(bytes);
      return {
        createOnigScanner: (patterns: string[]) => new oniguruma.OnigScanner(patterns),
        createOnigString: (s: string) => new oniguruma.OnigString(s),
      };
    })();
    onigReady.catch(() => {
      onigReady = null;
    });
  }
  return onigReady;
}

/**
 * The grammars of the enabled extensions. A grammar that fails to parse is
 * reported once and colours nothing; the others keep working.
 */
export class TextMateGrammars {
  private readonly registry: Registry;
  private readonly byScope = new Map<string, GrammarSource>();
  private readonly loaded = new Map<string, Promise<IGrammar | null>>();
  private readonly unreadable = new Set<string>();
  readonly problems: string[] = [];

  constructor(onig: Promise<IOnigLib>, grammars: readonly GrammarSource[]) {
    for (const g of grammars) if (!this.byScope.has(g.scopeName)) this.byScope.set(g.scopeName, g);
    this.registry = new Registry({
      onigLib: onig,
      loadGrammar: async (scopeName): Promise<IRawGrammar | null> => {
        const g = this.byScope.get(scopeName);
        if (!g) return null;
        try {
          return parseRawGrammar(g.content, g.fileName);
        } catch {
          if (!this.unreadable.has(scopeName)) this.problems.push(`${g.fileName} is not a grammar Sunday can read`);
          this.unreadable.add(scopeName);
          return null;
        }
      },
      getInjections: (scopeName) => {
        const out: string[] = [];
        for (const g of this.byScope.values()) if (g.injectTo.includes(scopeName)) out.push(g.scopeName);
        return out;
      },
    });
  }

  /** The grammar that colours a language, if an extension gives one. */
  scopeForLanguage(language: string): string | null {
    for (const g of this.byScope.values()) if (g.language === language) return g.scopeName;
    return null;
  }

  /** The compiled grammar, or null when no extension gives it or it is broken. */
  grammar(scopeName: string): Promise<IGrammar | null> {
    if (!this.byScope.has(scopeName)) return Promise.resolve(null);
    let p = this.loaded.get(scopeName);
    if (!p) {
      p = this.registry.loadGrammar(scopeName).catch(() => {
        // An unreadable file was reported once, when it was parsed.
        if (!this.unreadable.has(scopeName)) this.problems.push(`the grammar ${scopeName} could not be loaded`);
        return null;
      });
      this.loaded.set(scopeName, p);
    }
    return p;
  }
}

/** Monaco's IState around a TextMate rule stack. */
export class TextMateState {
  constructor(readonly stack: StateStack) {}
  clone(): TextMateState {
    return new TextMateState(this.stack.clone());
  }
  equals(other: unknown): boolean {
    return other instanceof TextMateState && other.stack.equals(this.stack);
  }
}

export interface LineTokens {
  tokens: { startIndex: number; scopes: string }[];
  endState: TextMateState;
}

/**
 * A Monaco TokensProvider for one grammar. `timeLimitMs` stops a runaway
 * grammar on one long line instead of freezing the editor; the rest of that
 * line then keeps the last colour.
 */
export function tokensProvider(grammar: IGrammar, timeLimitMs = 100) {
  return {
    getInitialState: (): TextMateState => new TextMateState(INITIAL),
    tokenize(line: string, state: TextMateState): LineTokens {
      const result = grammar.tokenizeLine(line, state.stack, timeLimitMs);
      const tokens: { startIndex: number; scopes: string }[] = [];
      for (const t of result.tokens) {
        if (t.startIndex >= line.length && line.length > 0) break;
        const scopes = tokenScope(t.scopes);
        // Neighbours with the same colour become one token.
        if (tokens.length > 0 && tokens[tokens.length - 1]!.scopes === scopes) continue;
        tokens.push({ startIndex: t.startIndex, scopes });
      }
      return { tokens, endState: new TextMateState(result.ruleStack) };
    },
  };
}
