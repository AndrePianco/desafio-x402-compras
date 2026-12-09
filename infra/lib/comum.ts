import * as path from "node:path";
import * as cdk from "aws-cdk-lib";
import * as lambda from "aws-cdk-lib/aws-lambda";
import * as nodejs from "aws-cdk-lib/aws-lambda-nodejs";
import * as logs from "aws-cdk-lib/aws-logs";
import type { Construct } from "constructs";

export const RAIZ = path.join(__dirname, "../..");

/** Lambda Node 22 / arm64 empacotada com esbuild, log com retencao de 1 semana. */
export function funcaoNode(
  escopo: Construct,
  nome: string,
  entrada: string,
  opcoes: Partial<nodejs.NodejsFunctionProps> = {},
): nodejs.NodejsFunction {
  return new nodejs.NodejsFunction(escopo, nome, {
    entry: path.join(RAIZ, entrada),
    projectRoot: RAIZ,
    depsLockFilePath: path.join(RAIZ, "package-lock.json"),
    runtime: lambda.Runtime.NODEJS_22_X,
    architecture: lambda.Architecture.ARM_64,
    memorySize: 256,
    timeout: cdk.Duration.seconds(10),
    logGroup: new logs.LogGroup(escopo, `${nome}Logs`, {
      retention: logs.RetentionDays.ONE_WEEK,
      removalPolicy: cdk.RemovalPolicy.DESTROY,
    }),
    // ESM: os pacotes @x402 e o SDK v3 sao ESM; empacota tudo (sem depender do SDK do runtime).
    bundling: {
      minify: true,
      sourceMap: false,
      target: "node22",
      format: nodejs.OutputFormat.ESM,
      externalModules: [],
      mainFields: ["module", "main"],
      banner: "import { createRequire } from 'module'; const require = createRequire(import.meta.url);",
    },
    ...opcoes,
  });
}
