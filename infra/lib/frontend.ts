import * as fs from "node:fs";
import * as path from "node:path";
import * as cdk from "aws-cdk-lib";
import * as cloudfront from "aws-cdk-lib/aws-cloudfront";
import * as origins from "aws-cdk-lib/aws-cloudfront-origins";
import * as s3 from "aws-cdk-lib/aws-s3";
import * as s3deploy from "aws-cdk-lib/aws-s3-deployment";
import { Construct } from "constructs";
import { RAIZ } from "./comum";

/**
 * Frontend estatico: S3 privado + CloudFront (OAC). O config.json com URLs e
 * ids PUBLICOS (user pool, client, APIs) e gerado no deploy, sem rebuild.
 */
export class Frontend extends Construct {
  readonly distribuicao: cloudfront.Distribution;
  readonly url: string;

  constructor(scope: Construct, id: string) {
    super(scope, id);
    const bucket = new s3.Bucket(this, "Site", {
      blockPublicAccess: s3.BlockPublicAccess.BLOCK_ALL,
      encryption: s3.BucketEncryption.S3_MANAGED,
      enforceSSL: true,
      removalPolicy: cdk.RemovalPolicy.DESTROY,
      autoDeleteObjects: true,
    });
    this.distribuicao = new cloudfront.Distribution(this, "Cdn", {
      comment: "Agente de Compras x402",
      defaultRootObject: "index.html",
      defaultBehavior: {
        origin: origins.S3BucketOrigin.withOriginAccessControl(bucket),
        viewerProtocolPolicy: cloudfront.ViewerProtocolPolicy.REDIRECT_TO_HTTPS,
      },
      errorResponses: [{ httpStatus: 403, responseHttpStatus: 200, responsePagePath: "/index.html" }],
    });
    this.url = `https://${this.distribuicao.distributionDomainName}`;
    this.bucket = bucket;
  }

  private bucket: s3.Bucket;

  /** Publica frontend/dist + config.json (chamado depois que a API existe). */
  publicar(config: Record<string, string>) {
    const dist = path.join(RAIZ, "frontend/dist");
    const fontes = [s3deploy.Source.jsonData("config.json", config)];
    if (fs.existsSync(path.join(dist, "index.html"))) fontes.unshift(s3deploy.Source.asset(dist));
    new s3deploy.BucketDeployment(this, "Publicar", {
      destinationBucket: this.bucket,
      sources: fontes,
      distribution: this.distribuicao,
      distributionPaths: ["/*"],
      memoryLimit: 256,
    });
  }
}
