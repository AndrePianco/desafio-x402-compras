import { ConditionalCheckFailedException } from "@aws-sdk/client-dynamodb";
import { GetCommand, UpdateCommand, type DynamoDBDocumentClient } from "@aws-sdk/lib-dynamodb";
import { randomUUID } from "node:crypto";
import { ErroOrcamento, erroSaldo, type ControleOrcamento, type Reserva } from "./orcamento.js";

/**
 * Orcamento da tarefa persistido no DynamoDB (tabela Tarefas).
 *
 * Atributos numericos em unidades atomicas de USDC:
 *   teto        - copiado da config do usuario quando a tarefa nasce (backend)
 *   gasto       - compras confirmadas
 *   reservado   - reservas pendentes (assinadas, aguardando o seller)
 *   disponivel  - teto - gasto - reservado (mantido junto, porque a condicao
 *                 do DynamoDB nao faz soma: e ela que garante a atomicidade)
 *
 * Duas reservas concorrentes nunca passam do teto: o UpdateItem condicional
 * so subtrai se `disponivel >= valor`.
 */
export class OrcamentoDynamo implements ControleOrcamento {
  constructor(
    private db: DynamoDBDocumentClient,
    private tabela: string,
    private tarefaId: string,
  ) {}

  async reservar(valor: bigint): Promise<Reserva> {
    if (valor <= 0n) throw new ErroOrcamento("RESERVA_INVALIDA", "Valor da reserva deve ser positivo");
    const v = Number(valor);
    try {
      await this.db.send(
        new UpdateCommand({
          TableName: this.tabela,
          Key: { tarefa_id: this.tarefaId },
          UpdateExpression: "SET disponivel = disponivel - :v, reservado = reservado + :v",
          ConditionExpression: "attribute_exists(tarefa_id) AND teto > :zero AND disponivel >= :v",
          ExpressionAttributeValues: { ":v": v, ":zero": 0 },
        }),
      );
    } catch (e) {
      if (!(e instanceof ConditionalCheckFailedException)) throw e;
      const atual = await this.ler();
      if (!atual) throw new ErroOrcamento("RESERVA_INVALIDA", "Tarefa inexistente");
      if (atual.teto === 0n) throw new ErroOrcamento("TETO_ZERO", "Compras desativadas (teto 0)");
      throw erroSaldo(atual.disponivel, valor);
    }
    return { id: randomUUID(), valor };
  }

  async confirmar(r: Reserva) {
    await this.db.send(
      new UpdateCommand({
        TableName: this.tabela,
        Key: { tarefa_id: this.tarefaId },
        UpdateExpression: "SET reservado = reservado - :v, gasto = gasto + :v",
        ConditionExpression: "reservado >= :v",
        ExpressionAttributeValues: { ":v": Number(r.valor) },
      }),
    );
  }

  async liberar(r: Reserva) {
    await this.db.send(
      new UpdateCommand({
        TableName: this.tabela,
        Key: { tarefa_id: this.tarefaId },
        UpdateExpression: "SET reservado = reservado - :v, disponivel = disponivel + :v",
        ConditionExpression: "reservado >= :v",
        ExpressionAttributeValues: { ":v": Number(r.valor) },
      }),
    );
  }

  async ler() {
    const r = await this.db.send(
      new GetCommand({ TableName: this.tabela, Key: { tarefa_id: this.tarefaId }, ConsistentRead: true }),
    );
    if (!r.Item) return null;
    const n = (k: string) => BigInt(Number(r.Item![k] ?? 0));
    return {
      userId: r.Item.user_id as string,
      teto: n("teto"),
      gasto: n("gasto"),
      reservado: n("reservado"),
      disponivel: n("disponivel"),
    };
  }
}
