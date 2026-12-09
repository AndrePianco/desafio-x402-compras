import { useEffect, useState } from "react";
import {
  detalharTarefa,
  executarTarefa,
  lerCarteira,
  lerTeto,
  listarTarefas,
  salvarTeto,
  type Carteira,
  type Compra,
  type Evento,
  type ResumoTarefa,
} from "./api";

const EXEMPLOS = [
  "Onde o fone fone-bt-x1 sai mais barato com entrega para o CEP 01310100? É minha primeira compra na loja B.",
  "Quero o fone fone-bt-x1 com retirada na loja. Não é minha primeira compra em nenhuma loja.",
  "Qual loja tem o menor preço de etiqueta do fone fone-bt-x1? Não quero cupom nem entrega.",
];

const PRECOS: Record<string, string> = {
  comprar_cupons_publicos: "0,01",
  confirmar_cupom: "0,03",
  cotar_frete: "0,02",
  consultar_gratis: "grátis",
};

type Passo =
  | { tipo: "chamada"; id: string; nome: string; argumentos: Record<string, unknown> }
  | { tipo: "resultado"; id: string; resultado: unknown };

const basescan = (tx: string) => `https://sepolia.basescan.org/tx/${tx}`;

export default function Painel({ email, aoSair }: { email: string; aoSair: () => void }) {
  const [pedido, setPedido] = useState(EXEMPLOS[0]);
  const [teto, setTeto] = useState("");
  const [tetoSalvo, setTetoSalvo] = useState("");
  const [aviso, setAviso] = useState("");
  const [rodando, setRodando] = useState(false);
  const [passos, setPassos] = useState<Passo[]>([]);
  const [texto, setTexto] = useState("");
  const [resumo, setResumo] = useState<{ tarefa_id?: string; teto?: string; gasto?: string; compras?: Compra[] }>({});
  const [historico, setHistorico] = useState<ResumoTarefa[]>([]);

  const [carteira, setCarteira] = useState<Carteira | null>(null);
  const [lendoCarteira, setLendoCarteira] = useState(false);
  const [erroCarteira, setErroCarteira] = useState("");
  const atualizarCarteira = () => {
    setLendoCarteira(true);
    setErroCarteira("");
    lerCarteira()
      .then(setCarteira)
      .catch((e: unknown) => setErroCarteira(e instanceof Error ? e.message : "Falha ao ler o saldo."))
      .finally(() => setLendoCarteira(false));
  };
  const recarregar = () => {
    listarTarefas().then(setHistorico).catch(() => undefined);
    atualizarCarteira();
  };
  useEffect(() => {
    lerTeto()
      .then((t) => {
        setTeto(t.teto_usdc);
        setTetoSalvo(t.teto_usdc);
      })
      .catch((e) => setAviso(String(e.message ?? e)));
    recarregar();
  }, []);

  async function gravarTeto() {
    try {
      const t = await salvarTeto(teto.replace(",", "."));
      setTetoSalvo(t);
      setTeto(t);
      setAviso(`Teto salvo: ${t} USDC por tarefa.`);
    } catch (e) {
      setAviso((e as Error).message);
    }
  }

  async function executar() {
    setRodando(true);
    setPassos([]);
    setTexto("");
    setResumo({});
    setAviso("");
    try {
      await executarTarefa(pedido, (ev: Evento) => {
        if (ev.tipo === "tarefa") setResumo({ tarefa_id: ev.tarefa_id, teto: ev.teto_usdc });
        else if (ev.tipo === "texto") setTexto((t) => t + ev.delta);
        else if (ev.tipo === "tool_chamada") {
          setPassos((p) => [...p, { tipo: "chamada", id: ev.id, nome: ev.nome, argumentos: ev.argumentos }]);
          setTexto("");
        } else if (ev.tipo === "tool_resultado") setPassos((p) => [...p, { tipo: "resultado", id: ev.id, resultado: ev.resultado }]);
        else if (ev.tipo === "erro") setAviso(ev.mensagem);
        else if (ev.tipo === "fim")
          setResumo({ tarefa_id: ev.tarefa_id, teto: ev.teto_usdc, gasto: ev.gasto_usdc, compras: ev.compras });
      });
    } catch (e) {
      setAviso((e as Error).message);
    } finally {
      setRodando(false);
      recarregar();
    }
  }

  async function abrir(id: string) {
    const d = await detalharTarefa(id);
    setPassos([]);
    setPedido(d.tarefa.pedido);
    setTexto(d.tarefa.resposta ?? "");
    setResumo({ tarefa_id: id, teto: d.tarefa.teto_usdc, gasto: d.tarefa.gasto_usdc, compras: d.compras });
  }

  return (
    <div className="painel">
      <header>
        <h1>Agente de Compras x402</h1>
        <span>
          {email} · <button className="link" onClick={aoSair}>Sair</button>
        </span>
      </header>

      <main>
        <section className="cartao carteira">
          <div>
            <div className="rotulo">Carteira do comprador · Base Sepolia</div>
            <div className="saldo">
              {carteira
                ? Number(carteira.saldo_usdc).toLocaleString("pt-BR", { minimumFractionDigits: 2, maximumFractionDigits: 6 })
                : erroCarteira
                  ? "—"
                  : "…"}
              <span> USDC de teste</span>
            </div>
            {carteira && (
              <a className="nota" href={carteira.explorador} target="_blank" rel="noreferrer">
                {carteira.endereco.slice(0, 6)}…{carteira.endereco.slice(-4)} · ver no Basescan
              </a>
            )}
            {erroCarteira && (
              <div className="erro-carteira" role="alert">
                Não foi possível ler o saldo{carteira ? " atualizado" : ""}: {erroCarteira}
              </div>
            )}
          </div>
          <button onClick={atualizarCarteira} disabled={lendoCarteira}>
            {lendoCarteira ? "Lendo…" : "Atualizar"}
          </button>
        </section>

        <section className="cartao">
          <label htmlFor="pedido">Pedido</label>
          <textarea id="pedido" rows={3} value={pedido} onChange={(e) => setPedido(e.target.value)} />
          <div className="exemplos">
            {EXEMPLOS.map((x, i) => (
              <button key={i} className="chip" onClick={() => setPedido(x)}>
                Exemplo {i + 1}
              </button>
            ))}
          </div>

          <details>
            <summary>Opções avançadas</summary>
            <p className="nota">
              Teto de gasto por tarefa, em USDC de teste (Base Sepolia). Fica no backend: mensagens do chat e o
              modelo não conseguem alterá-lo. 0 desativa compras.
            </p>
            <div className="linha">
              <input value={teto} onChange={(e) => setTeto(e.target.value)} inputMode="decimal" aria-label="Teto em USDC" />
              <span>USDC</span>
              <button onClick={gravarTeto} disabled={rodando}>
                Salvar teto
              </button>
              <span className="nota">atual: {tetoSalvo || "…"}</span>
            </div>
          </details>

          <button className="primario" onClick={executar} disabled={rodando || !pedido.trim()}>
            {rodando ? "Executando…" : "Executar tarefa"}
          </button>
          {aviso && <p className="aviso">{aviso}</p>}
        </section>

        {(passos.length > 0 || texto || resumo.tarefa_id) && (
          <section className="cartao">
            <h2>
              Tarefa <code>{resumo.tarefa_id?.slice(0, 12)}</code>
              {resumo.teto && <span className="selo">teto {resumo.teto}</span>}
              {resumo.gasto && <span className="selo">gasto {resumo.gasto}</span>}
            </h2>
            <ol className="passos">
              {passos.map((p, i) =>
                p.tipo === "chamada" ? (
                  <li key={i} className="chamada">
                    <b>{p.nome}</b> <span className="preco">{PRECOS[p.nome] ?? ""}</span>
                    <code>{JSON.stringify(p.argumentos)}</code>
                  </li>
                ) : (
                  <li key={i} className="resultado">
                    <ResultadoTool r={p.resultado} />
                  </li>
                ),
              )}
            </ol>
            {texto && <div className="resposta">{texto}</div>}
            {resumo.compras && <TabelaCompras compras={resumo.compras} />}
          </section>
        )}

        <section className="cartao">
          <h2>Histórico</h2>
          <ul className="historico">
            {historico.map((t) => (
              <li key={t.tarefa_id}>
                <button className="link" onClick={() => abrir(t.tarefa_id)}>
                  {new Date(t.criada_em).toLocaleString("pt-BR")} · {t.status} · gasto {t.gasto_usdc}/{t.teto_usdc}
                </button>
                <div className="nota">{t.pedido}</div>
              </li>
            ))}
          </ul>
        </section>
      </main>
    </div>
  );
}

function ResultadoTool({ r }: { r: unknown }) {
  const o = (r ?? {}) as Record<string, unknown>;
  if (typeof o.status === "string") {
    return (
      <span className={`st st-${o.status}`}>
        {o.status} {o.valor_usdc ? `${o.valor_usdc} USDC` : ""} {o.motivo ? `· ${o.motivo}` : ""}
        {typeof o.transacao === "string" && (
          <>
            {" "}
            · <a href={basescan(o.transacao)} target="_blank" rel="noreferrer">tx</a>
          </>
        )}
      </span>
    );
  }
  return <span className="st">{o.gratis ? "dados gratuitos recebidos" : "resposta recebida"}</span>;
}

function TabelaCompras({ compras }: { compras: Compra[] }) {
  if (!compras.length) return <p className="nota">Nenhuma compra nesta tarefa (gasto zero).</p>;
  return (
    <table>
      <thead>
        <tr>
          <th>Oferta</th>
          <th>Status</th>
          <th>Valor</th>
          <th>Motivo / transação</th>
        </tr>
      </thead>
      <tbody>
        {compras.map((c, i) => (
          <tr key={c.sk ?? i}>
            <td>{c.oferta}</td>
            <td className={`st-${c.status}`}>{c.status}</td>
            <td>{c.valor_usdc ?? "-"}</td>
            <td>
              {c.transacao ? (
                <a href={basescan(c.transacao)} target="_blank" rel="noreferrer">
                  {c.transacao.slice(0, 10)}…
                </a>
              ) : (
                c.motivo
              )}
            </td>
          </tr>
        ))}
      </tbody>
    </table>
  );
}
