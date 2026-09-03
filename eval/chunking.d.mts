/**
 * eval/chunking.mjs 的类型声明
 * ---------------------------------------------------------------------------
 * 该模块是切块规则的单一来源，被 run-eval.mjs（JS）与
 * tests/chunking-parity.test.ts（TS）同时引用。
 */

export declare const CHUNK_VERSION: string;

export declare const CHUNK_RULES: {
  MIN_PARAGRAPH_LENGTH: number;
  MAX_CHUNKS: number;
  TARGET_CHUNK_CHARS: number;
  MAX_CHUNK_CHARS: number;
};

export declare function splitIntoSentences(text: string): string[];

/** 返回 [{ id: '1', text }, ...]，id 是字符串以对应 evidence_chunk_id */
export declare function chunkText(textContent: string): Array<{ id: string; text: string }>;
