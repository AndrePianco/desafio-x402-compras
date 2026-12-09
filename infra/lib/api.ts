import * as cdk from "aws-cdk-lib";
import * as apigw from "aws-cdk-lib/aws-apigateway";
import * as cognito from "aws-cdk-lib/aws-cognito";
import * as nodejs from "aws-cdk-lib/aws-lambda-nodejs";
import * as iam from "aws-cdk-lib/aws-iam";
import type * as kms from "aws-cdk-lib/aws-kms";
import * as path from "node:path";
import { Construct } from "constructs";
import { funcaoNode, RAIZ } from "./comum";
import type { Dados } from "./dados";

export interface ApiProps {
  dados: Dados;
  agenteRuntimeArn: string;
  origens: string[];
  sellerUrl: string;
  /** Chave KMS do buyer: a API so le a chave PUBLICA (saldo da carteira). */
  chaveBuyer: kms.IKey;
}

/**
 * Cognito (somente convite) + API Gateway REST do agente.
 * Todas as rotas exigem ACCESS token valido (autorizador Cognito com escopo):
 * sem token o proprio API Gateway responde 401 e nenhuma Lambda roda.
 */
export class Api extends Construct {
  readonly userPool: cognito.UserPool;
  readonly client: cognito.UserPoolClient;
  readonly restApi: apigw.RestApi;

  constructor(scope: Construct, id: string, props: ApiProps) {
    super(scope, id);
    const { dados } = props;

    this.userPool = new cognito.UserPool(this, "UserPool", {
      userPoolName: "x402-compras-usuarios",
      selfSignUpEnabled: false, // AllowAdminCreateUserOnly: so por convite
      userInvitation: {
        emailSubject: "Convite: Agente de Compras x402",
        emailBody:
          "Você foi convidado para o Agente de Compras x402.<br><br>" +
          "Usuário: <b>{username}</b><br>Senha temporária: <b>{####}</b><br><br>" +
          "No primeiro acesso você vai definir uma nova senha.",
      },
      signInAliases: { email: true },
      autoVerify: { email: true },
      standardAttributes: { email: { required: true, mutable: false } },
      passwordPolicy: { minLength: 8, requireDigits: true, requireLowercase: true, requireUppercase: true },
      accountRecovery: cognito.AccountRecovery.EMAIL_ONLY,
      featurePlan: cognito.FeaturePlan.LITE,
      removalPolicy: cdk.RemovalPolicy.DESTROY,
    });

    // Cliente publico (SPA + CLI): SRP no navegador, USER_PASSWORD na CLI de testes.
    this.client = this.userPool.addClient("App", {
      userPoolClientName: "app",
      generateSecret: false,
      authFlows: { userSrp: true, userPassword: true },
      preventUserExistenceErrors: true,
      accessTokenValidity: cdk.Duration.hours(1),
      idTokenValidity: cdk.Duration.hours(1),
      refreshTokenValidity: cdk.Duration.days(1),
    });

    const comuns = {
      TABELA_CONFIG: dados.config.tableName,
      TABELA_TAREFAS: dados.tarefas.tableName,
      TABELA_COMPRAS: dados.compras.tableName,
      ORIGENS_PERMITIDAS: props.origens.join(","),
    };

    const tarefas = funcaoNode(this, "Tarefas", "api/src/tarefas.ts", {
      timeout: cdk.Duration.minutes(3),
      memorySize: 512,
      environment: { ...comuns, AGENTE_RUNTIME_ARN: props.agenteRuntimeArn },
    });
    tarefas.addToRolePolicy(
      new iam.PolicyStatement({
        sid: "InvocarAgente",
        actions: ["bedrock-agentcore:InvokeAgentRuntime"],
        resources: [props.agenteRuntimeArn, `${props.agenteRuntimeArn}/runtime-endpoint/*`],
      }),
    );
    dados.config.grant(tarefas, "dynamodb:GetItem");
    dados.tarefas.grant(tarefas, "dynamodb:PutItem", "dynamodb:UpdateItem");
    dados.compras.grant(tarefas, "dynamodb:Query");

    const consultas = funcaoNode(this, "Consultas", "api/src/consultas.ts", {
      environment: { ...comuns, KMS_KEY_ID: props.chaveBuyer.keyId },
    });
    // Saldo da carteira: so a chave publica. kms:Sign segue exclusivo da role de pagamento.
    props.chaveBuyer.grant(consultas, "kms:GetPublicKey");
    dados.config.grant(consultas, "dynamodb:GetItem", "dynamodb:PutItem");
    dados.tarefas.grant(consultas, "dynamodb:GetItem", "dynamodb:Query");
    dados.compras.grant(consultas, "dynamodb:Query");

    this.restApi = new apigw.RestApi(this, "AgenteApi", {
      restApiName: "x402-compras-agente",
      description: "API do agente comprador (Cognito)",
      cloudWatchRole: false,
      deployOptions: { stageName: "prod", throttlingRateLimit: 5, throttlingBurstLimit: 10 },
      defaultCorsPreflightOptions: {
        allowOrigins: props.origens,
        allowMethods: ["GET", "POST", "PUT", "OPTIONS"],
        allowHeaders: ["Authorization", "Content-Type"],
        maxAge: cdk.Duration.hours(1),
      },
    });
    const corsErro = { "Access-Control-Allow-Origin": "'*'" };
    for (const [nome, tipo] of [
      ["NaoAutorizado", apigw.ResponseType.UNAUTHORIZED],
      ["AcessoNegado", apigw.ResponseType.ACCESS_DENIED],
      ["Erro4xx", apigw.ResponseType.DEFAULT_4XX],
      ["Erro5xx", apigw.ResponseType.DEFAULT_5XX],
    ] as const) {
      this.restApi.addGatewayResponse(nome, { type: tipo, responseHeaders: corsErro });
    }

    const autorizador = new apigw.CognitoUserPoolsAuthorizer(this, "Autorizador", {
      cognitoUserPools: [this.userPool],
      identitySource: "method.request.header.Authorization",
      resultsCacheTtl: cdk.Duration.minutes(5),
    });
    // Com escopo, o API Gateway aceita SO access token (ID token e recusado).
    const protegido: apigw.MethodOptions = {
      authorizer: autorizador,
      authorizationType: apigw.AuthorizationType.COGNITO,
      authorizationScopes: ["aws.cognito.signin.user.admin"],
    };

    const rTarefas = this.restApi.root.addResource("tarefas");
    rTarefas.addMethod(
      "POST",
      new apigw.LambdaIntegration(tarefas, {
        responseTransferMode: apigw.ResponseTransferMode.STREAM,
        timeout: cdk.Duration.minutes(3),
      }),
      protegido,
    );
    const iConsultas = new apigw.LambdaIntegration(consultas);
    rTarefas.addMethod("GET", iConsultas, protegido);
    rTarefas.addResource("{id}").addMethod("GET", iConsultas, protegido);
    const rConfig = this.restApi.root.addResource("config");
    rConfig.addMethod("GET", iConsultas, protegido);
    rConfig.addMethod("PUT", iConsultas, protegido);
    this.restApi.root.addResource("carteira").addMethod("GET", iConsultas, protegido);

    // Frontend na mesma API (a SCP da conta nega CloudFront). Publico: so arquivos estaticos.
    const dist = path.join(RAIZ, "frontend/dist");
    const site = funcaoNode(this, "Site", "api/src/site.ts", {
      environment: {
        USER_POOL_ID: this.userPool.userPoolId,
        USER_POOL_CLIENT_ID: this.client.userPoolClientId,
        SELLER_URL: props.sellerUrl,
      },
      bundling: {
        minify: true,
        sourceMap: false,
        target: "node22",
        format: nodejs.OutputFormat.ESM,
        externalModules: [],
        mainFields: ["module", "main"],
        banner: "import { createRequire } from 'module'; const require = createRequire(import.meta.url);",
        // Copia frontend/dist para <pacote>/site (se existir; no CI o synth roda sem build).
        commandHooks: {
          beforeBundling: () => [],
          beforeInstall: () => [],
          afterBundling: (_entrada: string, saida: string) => [
            `node "${path.join(RAIZ, "infra/copiar-site.cjs")}" "${dist}" "${path.join(saida, "site")}"`,
          ],
        },
      },
    });
    const iSite = new apigw.LambdaIntegration(site);
    const rApp = this.restApi.root.addResource("app");
    rApp.addMethod("GET", iSite);
    rApp.addResource("{proxy+}").addMethod("GET", iSite);
  }
}
