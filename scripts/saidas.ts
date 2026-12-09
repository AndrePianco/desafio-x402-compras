import { readFileSync } from "node:fs";
import { join } from "node:path";

/** Le infra/cdk-outputs.json (gerado por `npm run deploy`). */
export function saidas(): Record<string, string> {
  const caminho = join(import.meta.dirname, "../infra/cdk-outputs.json");
  try {
    return JSON.parse(readFileSync(caminho, "utf8")).X402Compras;
  } catch {
    throw new Error("infra/cdk-outputs.json nao encontrado. Rode o deploy primeiro (npm run deploy).");
  }
}

export function arg(nome: string, padrao?: string): string | undefined {
  const i = process.argv.indexOf(`--${nome}`);
  return i >= 0 ? process.argv[i + 1] : padrao;
}
export const flag = (nome: string) => process.argv.includes(`--${nome}`);
