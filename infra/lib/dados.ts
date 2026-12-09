import * as cdk from "aws-cdk-lib";
import * as dynamodb from "aws-cdk-lib/aws-dynamodb";
import { Construct } from "constructs";

/** Tabelas sob demanda, destruidas no `cdk destroy`. */
export class Dados extends Construct {
  /** user_id -> teto (USDC atomico). Escrita SO por PUT /config (Cognito). */
  readonly config: dynamodb.Table;
  /** tarefa_id -> pedido, status, teto, gasto, reservado, disponivel, resposta */
  readonly tarefas: dynamodb.Table;
  /** tarefa_id + sk -> uma tentativa de compra (PAGA, BLOQUEADA ou FALHOU) */
  readonly compras: dynamodb.Table;

  constructor(scope: Construct, id: string) {
    super(scope, id);
    const tabela = (nome: string, pk: string, sk?: string) =>
      new dynamodb.Table(this, nome, {
        partitionKey: { name: pk, type: dynamodb.AttributeType.STRING },
        ...(sk && { sortKey: { name: sk, type: dynamodb.AttributeType.STRING } }),
        billingMode: dynamodb.BillingMode.PAY_PER_REQUEST,
        removalPolicy: cdk.RemovalPolicy.DESTROY,
        pointInTimeRecoverySpecification: { pointInTimeRecoveryEnabled: false },
      });

    this.config = tabela("Config", "user_id");
    this.tarefas = tabela("Tarefas", "tarefa_id");
    this.compras = tabela("Compras", "tarefa_id", "sk");
    this.tarefas.addGlobalSecondaryIndex({
      indexName: "por_usuario",
      partitionKey: { name: "user_id", type: dynamodb.AttributeType.STRING },
      sortKey: { name: "criada_em", type: dynamodb.AttributeType.STRING },
    });
  }
}
