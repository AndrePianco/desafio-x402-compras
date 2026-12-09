import { BedrockAgentCoreClient, InvokeAgentRuntimeCommand } from "@aws-sdk/client-bedrock-agentcore";
import { PutCommand, QueryCommand, UpdateCommand } from "@aws-sdk/lib-dynamodb";
import type { APIGatewayProxyEvent } from "aws-lambda";
import { randomUUID } from "node:crypto";
import type { Readable } from "node:stream";
import { cabecalhosCors, db, env, tetoDoUsuario, usdc, usuarioDoToken } from "./comum.js";

const agentcore = new BedrockAgentCoreClient({});
const MAX_CARACTERES = 2000;

/**
 * POST /tarefas -- inicia uma tarefa do agente comprador (response streaming).
 *
 * 1. user_id vem do token (o API Gateway ja devolveu 401 a quem nao tem token
 *    valido: sem token, esta Lambda nem roda e nenhuma tarefa e criada).
 * 2. O TETO vem da tabela Config (definido em Opcoes avancadas ou pela CLI).
 *    O corpo da requisicao so traz o texto do pedido: nada nele altera o teto.
 * 3. Cria a tarefa (teto, gasto=0, reservado=0, disponivel=teto) e invoca o agente.
 * 4. Repassa o stream SSE e, no fim, grava resposta e total gasto.
 */
export const handler = awslambda.streamifyResponse<APIGatewayProxyEvent>(async (evento, resposta) => {
  const cors = cabecalhosCors(evento);
  const json = (statusCode: number, corpo: unknown) => {
    const s = awslambda.HttpResponseStream.from(resposta, {
      statusCode,
      headers: { "Content-Type": "application/json", ...cors },
    });
    s.write(JSON.stringify(corpo));
    s.end();
  };

  const userId = usuarioDoToken(evento);
  if (!userId) return json(401, { erro: "Nao autenticado." });

  let pedido: unknown;
  try {
    pedido = JSON.parse(evento.body ?? "{}").pedido;
  } catch {
    return json(400, { erro: "Corpo invalido." });
  }
  if (typeof pedido !== "string" || !pedido.trim()) return json(400, { erro: "Envie o campo 'pedido'." });
  if (pedido.length > MAX_CARACTERES) return json(400, { erro: `Pedido longo demais (max ${MAX_CARACTERES}).` });

  const tabela = env("TABELA_TAREFAS");
  const teto = await tetoDoUsuario(userId);
  const tarefaId = `tar_${randomUUID()}`;
  const criadaEm = new Date().toISOString();
  await db.send(
    new PutCommand({
      TableName: tabela,
      Item: {
        tarefa_id: tarefaId,
        user_id: userId,
        pedido: pedido.trim(),
        status: "EM_EXECUCAO",
        criada_em: criadaEm,
        teto,
        gasto: 0,
        reservado: 0,
        disponivel: teto,
      },
      ConditionExpression: "attribute_not_exists(tarefa_id)",
    }),
  );
  console.log(JSON.stringify({ tipo: "tarefa_criada", tarefa_id: tarefaId, user_id: userId, teto_usdc: usdc(teto) }));

  const stream = awslambda.HttpResponseStream.from(resposta, {
    statusCode: 200,
    headers: { "Content-Type": "text/event-stream; charset=utf-8", "Cache-Control": "no-cache", ...cors },
  });
  const enviar = (ev: Record<string, unknown>) => stream.write(`data: ${JSON.stringify(ev)}\n\n`);
  enviar({ tipo: "tarefa", tarefa_id: tarefaId, teto_usdc: usdc(teto), status: "EM_EXECUCAO" });

  let respostaFinal = "";
  let status = "FALHOU";
  try {
    const r = await agentcore.send(
      new InvokeAgentRuntimeCommand({
        agentRuntimeArn: env("AGENTE_RUNTIME_ARN"),
        runtimeSessionId: `sessao-${tarefaId}`, // uma microVM por tarefa (>= 33 chars)
        contentType: "application/json",
        accept: "text/event-stream",
        payload: Buffer.from(JSON.stringify({ tarefa_id: tarefaId, pedido: pedido.trim() })),
      }),
    );
    let pendente = "";
    for await (const pedaco of r.response as Readable) {
      pendente += Buffer.from(pedaco).toString("utf8");
      let quebra: number;
      while ((quebra = pendente.indexOf("\n")) >= 0) {
        const linha = pendente.slice(0, quebra).trim();
        pendente = pendente.slice(quebra + 1);
        if (!linha.startsWith("data:")) continue;
        let ev: Record<string, unknown>;
        try {
          ev = JSON.parse(linha.slice(5).trim());
        } catch {
          continue;
        }
        if (ev.tipo === "fim") {
          respostaFinal = String(ev.resposta ?? "");
          status = "CONCLUIDA";
        } else {
          enviar(ev);
        }
      }
    }
  } catch (e) {
    console.error(JSON.stringify({ tipo: "falha_tarefa", tarefa_id: tarefaId, erro: String(e) }));
    enviar({ tipo: "erro", mensagem: "Nao consegui falar com o agente agora." });
  }

  try {
    const fim = await db.send(
      new UpdateCommand({
        TableName: tabela,
        Key: { tarefa_id: tarefaId },
        UpdateExpression: "SET #s = :s, resposta = :r, concluida_em = :c",
        ExpressionAttributeNames: { "#s": "status" },
        ExpressionAttributeValues: { ":s": status, ":r": respostaFinal, ":c": new Date().toISOString() },
        ReturnValues: "ALL_NEW",
      }),
    );
    const compras = await db.send(
      new QueryCommand({
        TableName: env("TABELA_COMPRAS"),
        KeyConditionExpression: "tarefa_id = :t",
        ExpressionAttributeValues: { ":t": tarefaId },
      }),
    );
    enviar({
      tipo: "fim",
      tarefa_id: tarefaId,
      status,
      teto_usdc: usdc(Number(fim.Attributes?.teto ?? teto)),
      gasto_usdc: usdc(Number(fim.Attributes?.gasto ?? 0)),
      compras: compras.Items ?? [],
    });
  } finally {
    stream.end();
  }
});
