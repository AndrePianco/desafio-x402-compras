import { DynamoDBClient } from "@aws-sdk/client-dynamodb";
import { DynamoDBDocumentClient, GetCommand } from "@aws-sdk/lib-dynamodb";
import type { APIGatewayProxyEvent } from "aws-lambda";

export const db = DynamoDBDocumentClient.from(new DynamoDBClient({}), {
  marshallOptions: { removeUndefinedValues: true },
});

export function env(nome: string): string {
  const valor = process.env[nome];
  if (!valor) throw new Error(`Variavel de ambiente ${nome} nao configurada`);
  return valor;
}

/**
 * user_id = `sub` do ACCESS token do Cognito, ja validado pelo autorizador do
 * API Gateway (com escopo, que so aceita access token). Nunca vem do corpo.
 */
export function usuarioDoToken(evento: APIGatewayProxyEvent): string | undefined {
  const sub = evento.requestContext?.authorizer?.claims?.sub;
  return typeof sub === "string" && sub ? sub : undefined;
}

export function cabecalhosCors(evento: APIGatewayProxyEvent): Record<string, string> {
  const permitidas = (process.env.ORIGENS_PERMITIDAS ?? "")
    .split(",")
    .map((o) => o.trim())
    .filter(Boolean);
  const origem = evento.headers?.origin ?? evento.headers?.Origin;
  if (!origem || !permitidas.includes(origem)) return {};
  return { "Access-Control-Allow-Origin": origem, Vary: "Origin" };
}

/* ------------------------------------------------------------------ */
/* Teto de gasto por tarefa (USDC de teste, unidades atomicas, 6 casas) */
/* ------------------------------------------------------------------ */

export const TETO_PADRAO = 50_000; // 0,05 USDC
export const TETO_MAXIMO = 1_000_000; // 1,00 USDC: trava de seguranca do backend

export const usdc = (atomico: number) => (atomico / 1_000_000).toFixed(6);

/** "0.05" -> 50000. Aceita so decimal positivo com ate 6 casas, dentro de [0, TETO_MAXIMO]. */
export function tetoDeTexto(v: unknown): number | null {
  if (typeof v !== "string" && typeof v !== "number") return null;
  const m = /^(\d+)(?:[.,](\d{1,6}))?$/.exec(String(v).trim());
  if (!m) return null;
  const atomico = Number(m[1]) * 1_000_000 + Number((m[2] ?? "").padEnd(6, "0"));
  return Number.isSafeInteger(atomico) && atomico <= TETO_MAXIMO ? atomico : null;
}

/** Teto configurado pelo usuario (Opcoes avancadas / CLI) ou o padrao. */
export async function tetoDoUsuario(userId: string): Promise<number> {
  const r = await db.send(new GetCommand({ TableName: env("TABELA_CONFIG"), Key: { user_id: userId } }));
  const t = r.Item?.teto;
  return typeof t === "number" ? t : TETO_PADRAO;
}
