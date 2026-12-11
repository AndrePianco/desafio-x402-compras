import { fetchAuthSession } from "aws-amplify/auth";
import { config } from "./config";

export interface Compra {
  oferta: string;
  status: "PAGA" | "BLOQUEADA" | "FALHOU";
  valor_usdc?: string | null;
  motivo?: string;
  transacao?: string;
  sk?: string;
}

export type Evento =
  | { tipo: "tarefa"; tarefa_id: string; teto_usdc: string }
  | { tipo: "texto"; delta: string }
  | { tipo: "tool_chamada"; id: string; nome: string; argumentos: Record<string, unknown> }
  | { tipo: "tool_resultado"; id: string; resultado: unknown }
  | { tipo: "erro"; mensagem: string }
  | { tipo: "fim"; tarefa_id: string; status: string; teto_usdc: string; gasto_usdc: string; compras: Compra[] };

export interface ResumoTarefa {
  tarefa_id: string;
  pedido: string;
  status: string;
  criada_em: string;
  resposta?: string;
  teto_usdc: string;
  gasto_usdc: string;
}

/** ACCESS token do Cognito: o autorizador do API Gateway exige escopo e recusa ID token. */
async function auth(): Promise<Record<string, string>> {
  const { tokens } = await fetchAuthSession();
  const t = tokens?.accessToken?.toString();
  if (!t) throw new Error("Sessão expirada. Entre novamente.");
  return { Authorization: `Bearer ${t}` };
}

async function erro(r: Response) {
  if (r.status === 401) return new Error("401: sessão expirada ou token inválido.");
  const c = await r.json().catch(() => ({}));
  return new Error(c.erro ?? `Erro HTTP ${r.status}`);
}

export interface Carteira {
  endereco: string;
  rede: string;
  saldo_usdc: string;
  explorador: string;
  lido_em: string;
}

/** Saldo USDC da carteira do buyer, lido na Base Sepolia pelo backend. */
export async function lerCarteira(): Promise<Carteira> {
  const r = await fetch(`${config.apiUrl}/carteira`, { headers: await auth() });
  if (!r.ok) throw await erro(r);
  return r.json();
}

export async function lerTeto(): Promise<{ teto_usdc: string; maximo_usdc: string }> {
  const r = await fetch(`${config.apiUrl}/config`, { headers: await auth() });
  if (!r.ok) throw await erro(r);
  return r.json();
}

export async function salvarTeto(teto_usdc: string): Promise<string> {
  const r = await fetch(`${config.apiUrl}/config`, {
    method: "PUT",
    headers: { "Content-Type": "application/json", ...(await auth()) },
    body: JSON.stringify({ teto_usdc }),
  });
  if (!r.ok) throw await erro(r);
  return (await r.json()).teto_usdc;
}

export async function listarTarefas(): Promise<ResumoTarefa[]> {
  const r = await fetch(`${config.apiUrl}/tarefas`, { headers: await auth() });
  if (!r.ok) throw await erro(r);
  return (await r.json()).tarefas ?? [];
}

export async function detalharTarefa(id: string): Promise<{ tarefa: ResumoTarefa; compras: Compra[] }> {
  const r = await fetch(`${config.apiUrl}/tarefas/${encodeURIComponent(id)}`, { headers: await auth() });
  if (!r.ok) throw await erro(r);
  return r.json();
}

/** POST /tarefas em streaming (SSE). O corpo leva SO o pedido: o teto e do backend. */
export async function executarTarefa(pedido: string, aoReceber: (ev: Evento) => void) {
  const r = await fetch(`${config.apiUrl}/tarefas`, {
    method: "POST",
    headers: { "Content-Type": "application/json", ...(await auth()) },
    body: JSON.stringify({ pedido }),
  });
  if (!r.ok || !r.body) throw await erro(r);
  const leitor = r.body.pipeThrough(new TextDecoderStream()).getReader();
  let pendente = "";
  for (;;) {
    const { value, done } = await leitor.read();
    if (done) break;
    pendente += value;
    let i: number;
    while ((i = pendente.indexOf("\n")) >= 0) {
      const linha = pendente.slice(0, i).trim();
      pendente = pendente.slice(i + 1);
      if (!linha.startsWith("data:")) continue;
      try {
        aoReceber(JSON.parse(linha.slice(5).trim()));
      } catch {
        /* linha parcial */
      }
    }
  }
}
