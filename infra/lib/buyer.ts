import * as cdk from "aws-cdk-lib";
import * as iam from "aws-cdk-lib/aws-iam";
import * as kms from "aws-cdk-lib/aws-kms";
import type * as lambda from "aws-cdk-lib/aws-lambda";
import { Construct } from "constructs";
import { funcaoNode } from "./comum";
import type { Dados } from "./dados";

export interface BuyerProps {
  dados: Dados;
  sellerUrl: string;
  payTo: string;
}

/**
 * Carteira do buyer em AWS KMS + Lambda de pagamento.
 *
 * - Chave ECC_SECG_P256K1 / SIGN_VERIFY: a chave privada nunca sai do KMS
 *   (nada em variavel de ambiente, arquivo, Git, prompt ou log).
 * - kms:Sign: SO a role desta Lambda. A politica da chave NEGA kms:Sign a
 *   qualquer outro principal da conta (inclusive administradores).
 * - Cada chamada a kms:Sign fica no CloudTrail (auditoria).
 */
export class Buyer extends Construct {
  readonly chave: kms.Key;
  readonly funcao: lambda.Function;

  constructor(scope: Construct, id: string, props: BuyerProps) {
    super(scope, id);
    const { dados } = props;

    this.funcao = funcaoNode(this, "Pagamento", "buyer/src/lambda-tool.ts", {
      timeout: cdk.Duration.seconds(45),
      memorySize: 512,
      description: "Buyer x402: valida teto/politica e assina com KMS",
      environment: {
        TABELA_TAREFAS: dados.tarefas.tableName,
        TABELA_COMPRAS: dados.compras.tableName,
        SELLER_URL: props.sellerUrl,
        SELLER_PAY_TO: props.payTo,
      },
    });
    const role = this.funcao.role as iam.Role;

    this.chave = new kms.Key(this, "Carteira", {
      description: "Carteira do buyer x402 (Base Sepolia). Assinatura restrita a role de pagamento.",
      keySpec: kms.KeySpec.ECC_SECG_P256K1,
      keyUsage: kms.KeyUsage.SIGN_VERIFY,
      alias: "alias/x402-compras-buyer",
      removalPolicy: cdk.RemovalPolicy.DESTROY,
      pendingWindow: cdk.Duration.days(7),
    });
    // Em politica de CHAVE, resources "*" significa "esta chave" (nao ha outro valor valido).
    // E um DENY: restringe, nao concede.
    this.chave.addToResourcePolicy(
      // nosemgrep: cdk-iam-wildcard-resource
      new iam.PolicyStatement({
        sid: "SoARoleDePagamentoAssina",
        effect: iam.Effect.DENY,
        principals: [new iam.AnyPrincipal()],
        actions: ["kms:Sign"],
        resources: ["*"],
        conditions: { ArnNotEquals: { "aws:PrincipalArn": role.roleArn } },
      }),
    );
    this.chave.grant(role, "kms:Sign", "kms:GetPublicKey");
    this.funcao.addEnvironment("KMS_KEY_ID", this.chave.keyId);

    // Orcamento: le e atualiza SO a linha da tarefa; registra compras.
    dados.tarefas.grant(this.funcao, "dynamodb:GetItem", "dynamodb:UpdateItem");
    dados.compras.grant(this.funcao, "dynamodb:PutItem");
  }
}
