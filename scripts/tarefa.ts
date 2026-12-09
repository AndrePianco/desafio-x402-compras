/**
 * CLI do agente pela API na AWS (servicos locais podem estar desligados).
 *
 *   $env:COGNITO_SENHA="..."   # senha da conta convidada (nunca no argumento)
 *   npm run tarefa -- --email voce@exemplo.com --teto 0.03 "Onde o fone sai mais barato com entrega ...?"
 *   npm run tarefa -- --sem-token "qualquer pedido"     # demonstra o 401
 *
 * --teto chama PUT /config ANTES de criar a tarefa: e a unica forma de mudar o teto.
 */
import { CognitoIdentityProviderClient, InitiateAuthCommand } from "@aws-sdk/client-cognito-identity-provider";
import { arg, flag, saidas } from "./saidas.js";

const s = saidas();
const api = s.ApiUrl.replace(/\/+$/, "");
const pedido = process.argv.slice(2).filter((a, i, v) => !a.startsWith("--") && !v[i - 1]?.match(/^--(email|teto)$/)).at(-1);
if (!pedido) throw new Error('Informe o pedido entre aspas, ex.: npm run tarefa -- --email x@y.com "..."');

let headers: Record<string, string> = { "Content-Type": "application/json" };
if (!flag("sem-token")) {
  const email = arg("email");
  const senha = process.env.COGNITO_SENHA;
  if (!email || !senha) throw new Error("Use --email e defina COGNITO_SENHA no ambiente.");
  const cognito = new CognitoIdentityProviderClient({ region: "us-east-1" });
  const auth = await cognito.send(
    new InitiateAuthCommand({
      AuthFlow: "USER_PASSWORD_AUTH",
      ClientId: s.UserPoolClientId,
      AuthParameters: { USERNAME: email, PASSWORD: senha },
    }),
  );
  const token = auth.AuthenticationResult?.AccessToken;
  if (!token) throw new Error(`Login nao concluido (desafio pendente: ${auth.ChallengeName}). Troque a senha no frontend primeiro.`);
  headers = { ...headers, Authorization: `Bearer ${token}` };

  const teto = arg("teto");
  if (teto) {
    const r = await fetch(`${api}/config`, { method: "PUT", headers, body: JSON.stringify({ teto_usdc: teto }) });
    console.log(`PUT /config -> HTTP ${r.status} ${await r.text()}`);
  }
}

const r = await fetch(`${api}/tarefas`, { method: "POST", headers, body: JSON.stringify({ pedido }) });
console.log(`POST /tarefas -> HTTP ${r.status}`);
if (!r.ok || !r.body) {
  console.log(await r.text());
  process.exit(r.status === 401 ? 0 : 1);
}
const dec = new TextDecoder();
let pendente = "";
for await (const pedaco of r.body as unknown as AsyncIterable<Uint8Array>) {
  pendente += dec.decode(pedaco, { stream: true });
  let i: number;
  while ((i = pendente.indexOf("\n")) >= 0) {
    const linha = pendente.slice(0, i).trim();
    pendente = pendente.slice(i + 1);
    if (!linha.startsWith("data:")) continue;
    const ev = JSON.parse(linha.slice(5));
    if (ev.tipo === "texto") process.stdout.write(ev.delta);
    else if (ev.tipo === "tool_chamada") console.log(`\n-> ${ev.nome} ${JSON.stringify(ev.argumentos)}`);
    else if (ev.tipo === "tool_resultado") {
      const o = ev.resultado ?? {};
      console.log(`<- ${o.status ?? (o.gratis ? "GRATIS" : "ok")} ${o.valorUsdc ?? ""} ${o.motivo ?? ""} ${o.transacao ?? ""}`);
    } else if (ev.tipo === "tarefa") console.log(`tarefa ${ev.tarefa_id} | teto ${ev.teto_usdc} USDC`);
    else if (ev.tipo === "fim") {
      console.log(`\n\n== ${ev.status} | gasto ${ev.gasto_usdc} de ${ev.teto_usdc} USDC`);
      for (const c of ev.compras) console.log(`   ${c.oferta} ${c.status} ${c.valor_usdc ?? ""} ${c.motivo ?? c.transacao ?? ""}`);
    } else if (ev.tipo === "erro") console.log(`\nERRO: ${ev.mensagem}`);
  }
}
