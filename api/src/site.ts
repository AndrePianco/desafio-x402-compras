import type { APIGatewayProxyEvent, APIGatewayProxyResult } from "aws-lambda";
import { existsSync, readFileSync } from "node:fs";
import { dirname, extname, join, normalize } from "node:path";
import { fileURLToPath } from "node:url";

/**
 * GET /app e /app/{proxy+}: serve o frontend (frontend/dist, copiado para
 * dentro do pacote da Lambda no synth) pelo MESMO API Gateway da API do agente.
 *
 * Por que nao CloudFront: a organizacao da conta tem uma SCP que nega
 * cloudfront:CreateOriginAccessControl. Mesma origem = sem CORS.
 *
 * Rota publica de proposito: so entrega HTML/JS/CSS e o config.json (ids
 * PUBLICOS). Todas as rotas que iniciam tarefa, mudam teto ou acionam o
 * buyer continuam exigindo access token do Cognito.
 */
const PASTA = join(dirname(fileURLToPath(import.meta.url)), "site");
const TIPOS: Record<string, string> = {
  ".html": "text/html; charset=utf-8",
  ".js": "text/javascript; charset=utf-8",
  ".css": "text/css; charset=utf-8",
  ".json": "application/json",
  ".svg": "image/svg+xml",
  ".txt": "text/plain; charset=utf-8",
};

export async function handler(evento: APIGatewayProxyEvent): Promise<APIGatewayProxyResult> {
  const caminho = evento.pathParameters?.proxy ?? "";

  // /app e /app/ chegam iguais (o API Gateway tira a barra): os dois servem o index.html,
  // e o build usa caminhos absolutos (/prod/app/...), entao nao ha redirecionamento.
  if (caminho === "config.json") {
    const ctx = evento.requestContext;
    return {
      statusCode: 200,
      headers: { "Content-Type": "application/json", "Cache-Control": "no-store" },
      body: JSON.stringify({
        region: process.env.AWS_REGION,
        userPoolId: process.env.USER_POOL_ID,
        userPoolClientId: process.env.USER_POOL_CLIENT_ID,
        apiUrl: `https://${ctx.domainName}/${ctx.stage}`,
        sellerUrl: process.env.SELLER_URL,
      }),
    };
  }

  const relativo = normalize(caminho || "index.html").replace(/^([/\\]|\.\.[/\\])+/, "");
  let arquivo = join(PASTA, relativo);
  if (!arquivo.startsWith(PASTA) || !existsSync(arquivo) || !extname(arquivo)) arquivo = join(PASTA, "index.html");
  if (!existsSync(arquivo)) {
    return { statusCode: 503, headers: { "Content-Type": "text/plain" }, body: "Frontend nao foi buildado (npm run build)." };
  }
  const ehAsset = relativo.startsWith("assets");
  return {
    statusCode: 200,
    headers: {
      "Content-Type": TIPOS[extname(arquivo)] ?? "application/octet-stream",
      "Cache-Control": ehAsset ? "public, max-age=31536000, immutable" : "no-cache",
      "X-Content-Type-Options": "nosniff",
    },
    body: readFileSync(arquivo, "utf8"),
  };
}
