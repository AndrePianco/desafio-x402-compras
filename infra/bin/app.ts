#!/usr/bin/env node
import * as cdk from "aws-cdk-lib";
import { X402ComprasStack } from "../lib/stack";

const app = new cdk.App();
// Deploy MANUAL (cdk deploy no terminal). Nenhum workflow de CI faz deploy.
new X402ComprasStack(app, "X402Compras", {
  env: { account: process.env.CDK_DEFAULT_ACCOUNT, region: "us-east-1" },
  description: "Desafio x402 - trilha Compras (seller, buyer KMS, agente AgentCore, Cognito)",
});
cdk.Tags.of(app).add("projeto", "x402-compras");
