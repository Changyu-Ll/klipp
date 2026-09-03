/**
 * eval/judge-prompt.mjs 的类型声明
 * ---------------------------------------------------------------------------
 * 该模块是判定 Prompt 的单一来源，被 run-eval.mjs（JS）与
 * tests/judge-parity.test.ts（TS）同时引用。
 * 有了这份声明，parity 测试就能在类型层面而不只是运行时比对两份实现。
 */

export declare const JUDGE_PROMPT_VERSION: string;
export declare const SYSTEM_PROMPT_CORE: string;
export declare const OUTPUT_FORMAT_HINT: string;
export declare const SYSTEM_PROMPT: string;
export declare const JUDGE_SCHEMA: Record<string, unknown>;
export declare const JUDGE_TYPES: string[];
export declare const BLOCK_SECTIONS: string[];

export declare function buildUserPrompt(
  kb: { name: string; blocks: Array<{ title: string; body: string; cites: string }> },
  card: { title: string; site: string; chunks: Array<{ id: string; text: string }> },
): string;
