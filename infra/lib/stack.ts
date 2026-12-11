import * as cdk from "aws-cdk-lib";
import type { Construct } from "constructs";
import { Agente } from "./agente";
import { Api } from "./api";
import { Buyer } from "./buyer";
import { Dados } from "./dados";
import { Frontend } from "./frontend";
import { Seller } from "./seller";

/**
 * Tudo em us-east-1: seller x402 publico, buyer com carteira KMS, agente
 * Strands no AgentCore, API com Cognito e frontend em CloudFront.
 *
 * Contexto (deploy manual):
 *   -c payTo=0x...            endereco PUBLICO do seller (obrigatorio)
 *   -c facilitador=https://x402.org/facilitator
 *   -c modelo=us.anthropic.claude-haiku-4-5-20251001-v1:0
 *   -c frontend=cloudfront    tambem publica em S3 + CloudFront (a SCP desta conta nega CloudFront;
 *                             por padrao o frontend e servido pela propria API em /app/)
 */
export class X402ComprasStack extends cdk.Stack {
  constructor(scope: Construct, id: string, props?: cdk.StackProps) {
    super(scope, id, props);
    const ctx = (k: string) => this.node.tryGetContext(k) as string | undefined;

    const payTo = ctx("payTo") ?? "0x0000000000000000000000000000000000000000";
    if (!/^0x[0-9a-fA-F]{40}$/.test(payTo)) throw new Error("Contexto payTo invalido (endereco 0x...)");
    const facilitador = ctx("facilitador") ?? "https://x402.org/facilitator";
    const modeloId = ctx("modelo") ?? "us.anthropic.claude-haiku-4-5-20251001-v1:0";
    const comCloudFront = ctx("frontend") === "cloudfront";

    const dados = new Dados(this, "Dados");
    const seller = new Seller(this, "Seller", { payTo, facilitatorUrl: facilitador });
    const buyer = new Buyer(this, "Buyer", { dados, sellerUrl: seller.api.url, payTo });
    const agente = new Agente(this, "Agente", { modeloId, buyer: buyer.funcao });

    const frontend = comCloudFront ? new Frontend(this, "Frontend") : undefined;
    const origens = ["http://localhost:5173", ...(frontend ? [frontend.url] : [])];
    const api = new Api(this, "Api", {
      dados,
      agenteRuntimeArn: agente.runtime.attrAgentRuntimeArn,
      origens,
      sellerUrl: seller.api.url,
      chaveBuyer: buyer.chave,
    });

    frontend?.publicar({
      region: this.region,
      userPoolId: api.userPool.userPoolId,
      userPoolClientId: api.client.userPoolClientId,
      apiUrl: api.restApi.url,
      sellerUrl: seller.api.url,
    });

    const saida = (nome: string, valor: string) => new cdk.CfnOutput(this, nome, { value: valor });
    saida("SellerUrl", seller.api.url);
    saida("ApiUrl", api.restApi.url);
    saida("UserPoolId", api.userPool.userPoolId);
    saida("UserPoolClientId", api.client.userPoolClientId);
    saida("BuyerKmsKeyId", buyer.chave.keyId);
    saida("BuyerFunction", buyer.funcao.functionName);
    saida("AgenteRuntimeArn", agente.runtime.attrAgentRuntimeArn);
    saida("TabelaTarefas", dados.tarefas.tableName);
    saida("TabelaCompras", dados.compras.tableName);
    saida("FrontendUrl", frontend ? frontend.url : `${api.restApi.url}app/`);
  }
}
