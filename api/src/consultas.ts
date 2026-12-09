import { GetCommand, PutCommand, QueryCommand } from "@aws-sdk/lib-dynamodb";
import type { APIGatewayProxyEvent, APIGatewayProxyResult } from "aws-lambda";
import { lerCarteira } from "./carteira.js";
import { cabecalhosCors, db, env, TETO_MAXIMO, tetoDeTexto, tetoDoUsuario, usdc, usuarioDoToken } from "./comum.js";

/**
 * GET  /config          -> teto atual do usuario
 * PUT  /config          -> define o teto (Opcoes avancadas / CLI). Unica via de mudar o teto.
 * GET  /tarefas         -> ultimas tarefas do usuario
 * GET  /tarefas/{id}    -> tarefa + registro de compras (autorizadas e bloqueadas)
 * GET  /carteira        -> endereco e saldo USDC (Base Sepolia) da carteira do buyer
 */
export async function handler(evento: APIGatewayProxyEvent): Promise<APIGatewayProxyResult> {
  const headers = { "Content-Type": "application/json", ...cabecalhosCors(evento) };
  const r = (statusCode: number, corpo: unknown) => ({ statusCode, headers, body: JSON.stringify(corpo) });
  const userId = usuarioDoToken(evento);
  if (!userId) return r(401, { erro: "Nao autenticado." });

  try {
    if (evento.resource === "/carteira") return r(200, await lerCarteira(env("KMS_KEY_ID")));

    if (evento.resource === "/config") {
      if (evento.httpMethod === "PUT") {
        let corpo: { teto_usdc?: unknown };
        try {
          corpo = JSON.parse(evento.body ?? "{}");
        } catch {
          return r(400, { erro: "Corpo invalido." });
        }
        const teto = tetoDeTexto(corpo.teto_usdc);
        if (teto === null) return r(400, { erro: `teto_usdc deve ser um valor entre 0 e ${usdc(TETO_MAXIMO)}.` });
        await db.send(
          new PutCommand({
            TableName: env("TABELA_CONFIG"),
            Item: { user_id: userId, teto, atualizado_em: new Date().toISOString() },
          }),
        );
        console.log(JSON.stringify({ tipo: "teto_configurado", user_id: userId, teto_usdc: usdc(teto) }));
        return r(200, { teto_usdc: usdc(teto) });
      }
      return r(200, { teto_usdc: usdc(await tetoDoUsuario(userId)), maximo_usdc: usdc(TETO_MAXIMO) });
    }

    if (evento.resource === "/tarefas/{id}") {
      const id = evento.pathParameters?.id ?? "";
      const t = await db.send(new GetCommand({ TableName: env("TABELA_TAREFAS"), Key: { tarefa_id: id } }));
      if (!t.Item || t.Item.user_id !== userId) return r(404, { erro: "Tarefa nao encontrada." });
      const compras = await db.send(
        new QueryCommand({
          TableName: env("TABELA_COMPRAS"),
          KeyConditionExpression: "tarefa_id = :t",
          ExpressionAttributeValues: { ":t": id },
        }),
      );
      return r(200, { tarefa: formatar(t.Item), compras: compras.Items ?? [] });
    }

    const lista = await db.send(
      new QueryCommand({
        TableName: env("TABELA_TAREFAS"),
        IndexName: "por_usuario",
        KeyConditionExpression: "user_id = :u",
        ExpressionAttributeValues: { ":u": userId },
        ScanIndexForward: false,
        Limit: 20,
      }),
    );
    return r(200, { tarefas: (lista.Items ?? []).map(formatar) });
  } catch (e) {
    console.error(JSON.stringify({ tipo: "falha_consulta", erro: String(e) }));
    return r(500, { erro: "Falha ao consultar. Tente novamente." });
  }
}

function formatar(t: Record<string, unknown>) {
  return {
    tarefa_id: t.tarefa_id,
    pedido: t.pedido,
    status: t.status,
    criada_em: t.criada_em,
    resposta: t.resposta,
    teto_usdc: usdc(Number(t.teto ?? 0)),
    gasto_usdc: usdc(Number(t.gasto ?? 0)),
  };
}
