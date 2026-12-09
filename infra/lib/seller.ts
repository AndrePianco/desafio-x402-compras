import * as cdk from "aws-cdk-lib";
import * as apigw from "aws-cdk-lib/aws-apigateway";
import type * as lambda from "aws-cdk-lib/aws-lambda";
import { Construct } from "constructs";
import { funcaoNode } from "./comum";

export interface SellerProps {
  /** Endereco PUBLICO que recebe os USDC de teste. */
  payTo: string;
  facilitatorUrl: string;
}

/**
 * Seller x402 v2: Express em Lambda atras de um API Gateway PUBLICO.
 * Sem Cognito de proposito: qualquer cliente x402 consulta /ofertas e /vitrine
 * e paga as rotas protegidas sem login.
 */
export class Seller extends Construct {
  readonly api: apigw.LambdaRestApi;
  readonly funcao: lambda.Function;

  constructor(scope: Construct, id: string, props: SellerProps) {
    super(scope, id);
    this.funcao = funcaoNode(this, "Seller", "seller/src/lambda.ts", {
      timeout: cdk.Duration.seconds(28), // a liquidacao on-chain acontece antes da resposta
      memorySize: 512,
      environment: { SELLER_PAY_TO: props.payTo, FACILITATOR_URL: props.facilitatorUrl },
    });
    this.api = new apigw.LambdaRestApi(this, "Api", {
      restApiName: "x402-compras-seller",
      description: "Seller x402 (cupons e frete) - publico, pago por requisicao",
      handler: this.funcao,
      proxy: true,
      cloudWatchRole: false,
      deployOptions: { stageName: "prod", throttlingRateLimit: 10, throttlingBurstLimit: 20 },
      defaultCorsPreflightOptions: {
        allowOrigins: apigw.Cors.ALL_ORIGINS,
        allowHeaders: ["Content-Type", "PAYMENT-SIGNATURE", "X-PAYMENT"],
        exposeHeaders: ["PAYMENT-REQUIRED", "PAYMENT-RESPONSE", "X-PAYMENT-RESPONSE"],
      },
    });
  }
}
