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
import Markdown from "./Markdown";

const EXEMPLOS = [
  {
    rotulo: "Entrega · 1ª compra na B",
    texto: "Onde o fone fone-bt-x1 sai mais barato com entrega para o CEP 01310100? É minha primeira compra na loja B.",
  },
  {
    rotulo: "Retirada na loja",
    texto: "Quero o fone fone-bt-x1 com retirada na loja. Não é minha primeira compra em nenhuma loja.",
  },
  {
    rotulo: "Só preço de etiqueta",
    texto: "Qual loja tem o menor preço de etiqueta do fone fone-bt-x1? Não quero cupom nem entrega.",
  },
];

/** Nome amigavel e preco (USDC de teste) de cada ferramenta do agente. */
const FERRAMENTAS: Record<string, { nome: string; preco: string | null }> = {
  consultar_gratis: { nome: "Vitrine e catálogo de ofertas", preco: null },
  comprar_cupons_publicos: { nome: "Cupons públicos das lojas", preco: "0,01" },
  confirmar_cupom: { nome: "Confirmar cupom no carrinho", preco: "0,03" },
  cotar_frete: { nome: "Cotar frete para o CEP", preco: "0,02" },
};

const MOTIVOS: Record<string, string> = {
  SALDO_INSUFICIENTE: "teto da tarefa não cobre esta consulta",
  TETO_ZERO: "compras desativadas (teto 0)",
  PAGAMENTO_EM_ANDAMENTO: "outra compra em andamento",
  VALOR_ACIMA_DO_ANUNCIADO: "valor acima do catálogo",
  DESTINATARIO_NAO_PERMITIDO: "destinatário fora da allowlist",
  REDE_NAO_PERMITIDA: "rede diferente da Base Sepolia",
  ATIVO_NAO_PERMITIDO: "ativo diferente do USDC",
  SELLER_NAO_PEDIU_PAGAMENTO: "o seller não respondeu com 402",
  PAGAMENTO_NAO_LIQUIDADO: "o pagamento não foi liquidado",
};

type Passo = { id: string; nome: string; argumentos: Record<string, unknown>; resultado?: unknown };

const basescan = (tx: string) => `https://sepolia.basescan.org/tx/${tx}`;
const usdc = (v?: string | number | null) =>
  v === undefined || v === null || v === ""
    ? "—"
    : Number(v).toLocaleString("pt-BR", { minimumFractionDigits: 2, maximumFractionDigits: 4 });

export default function Painel({ email, aoSair }: { email: string; aoSair: () => void }) {
  const [pedido, setPedido] = useState(EXEMPLOS[0].texto);
  const [teto, setTeto] = useState("");
  const [tetoSalvo, setTetoSalvo] = useState("");
  const [avisoTeto, setAvisoTeto] = useState("");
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
      .catch((e) => setAvisoTeto(String(e.message ?? e)));
    recarregar();
  }, []);

  async function gravarTeto() {
    try {
      const t = await salvarTeto(teto.replace(",", "."));
      setTetoSalvo(t);
      setTeto(t);
      setAvisoTeto("Teto salvo. Vale para as próximas tarefas.");
    } catch (e) {
      setAvisoTeto((e as Error).message);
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
          setPassos((p) => [...p, { id: ev.id, nome: ev.nome, argumentos: ev.argumentos }]);
          setTexto("");
        } else if (ev.tipo === "tool_resultado")
          setPassos((p) => p.map((x) => (x.id === ev.id ? { ...x, resultado: ev.resultado } : x)));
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
    try {
      const d = await detalharTarefa(id);
      setPassos([]);
      setAviso("");
      setPedido(d.tarefa.pedido);
      setTexto(d.tarefa.resposta ?? "");
      setResumo({ tarefa_id: id, teto: d.tarefa.teto_usdc, gasto: d.tarefa.gasto_usdc, compras: d.compras });
      window.scrollTo({ top: 0, behavior: "smooth" });
    } catch (e) {
      setAviso((e as Error).message);
    }
  }

  // Gasto ao vivo (antes do evento "fim"): soma das compras pagas ja retornadas.
  const gastoAoVivo = passos.reduce((s, p) => {
    const r = (p.resultado ?? {}) as Record<string, unknown>;
    return r.status === "PAGA" ? s + Number(r.valor_usdc ?? 0) : s;
  }, 0);
  const gasto = resumo.gasto !== undefined ? Number(resumo.gasto) : gastoAoVivo;
  const tetoTarefa = Number(resumo.teto ?? tetoSalvo ?? 0);
  const temTarefa = rodando || passos.length > 0 || !!texto || !!resumo.tarefa_id;

  return (
    <div className="painel">
      <header className="topo">
        <div className="marca-topo">
          <span className="logo" aria-hidden>
            x4
          </span>
          <div>
            <h1>Agente de Compras</h1>
            <p>Menor preço final com informação paga via x402</p>
          </div>
        </div>
        <div className="conta">
          <span className="rede">
            <i /> Base Sepolia · testnet
          </span>
          <span className="email">{email}</span>
          <button className="fantasma" onClick={aoSair}>
            Sair
          </button>
        </div>
      </header>

      <div className="grade">
        <main className="coluna-principal">
          <section className="cartao compositor">
            <label htmlFor="pedido">O que você quer comprar?</label>
            <textarea
              id="pedido"
              rows={3}
              value={pedido}
              onChange={(e) => setPedido(e.target.value)}
              onKeyDown={(e) => {
                if (e.key === "Enter" && (e.ctrlKey || e.metaKey) && !rodando && pedido.trim()) executar();
              }}
              placeholder="Ex.: Onde o fone sai mais barato com entrega para o CEP 01310100?"
            />
            <div className="rodape-compositor">
              <div className="exemplos">
                {EXEMPLOS.map((x) => (
                  <button
                    key={x.rotulo}
                    className={`chip${pedido === x.texto ? " ativo" : ""}`}
                    onClick={() => setPedido(x.texto)}
                  >
                    {x.rotulo}
                  </button>
                ))}
              </div>
              <button className="primario" onClick={executar} disabled={rodando || !pedido.trim()}>
                {rodando ? (
                  <>
                    <span className="giro" /> Pesquisando…
                  </>
                ) : (
                  "Executar tarefa"
                )}
              </button>
            </div>
            <p className="dica">
              Cada execução é uma tarefa nova com o teto atual. Escreva tudo no mesmo pedido: entrega ou retirada, CEP e
              se é a primeira compra em alguma loja.
            </p>
            {aviso && <p className="alerta">{aviso}</p>}
          </section>

          {temTarefa ? (
            <section className="cartao tarefa">
              <div className="tarefa-topo">
                <div>
                  <span className="rotulo">Tarefa</span>
                  <code className="id">{resumo.tarefa_id ? resumo.tarefa_id.slice(0, 13) : "criando…"}</code>
                </div>
                <Orcamento gasto={gasto} teto={tetoTarefa} />
              </div>

              {passos.length > 0 && (
                <ol className="linha-tempo">
                  {passos.map((p) => (
                    <PassoItem key={p.id} p={p} />
                  ))}
                </ol>
              )}

              {rodando && !texto && (
                <p className="pensando">
                  <span className="pontos">
                    <i />
                    <i />
                    <i />
                  </span>
                  O agente está avaliando o que vale a pena comprar
                </p>
              )}

              {texto && (
                <div className="resposta">
                  <span className="rotulo">Resposta</span>
                  <Markdown texto={texto} />
                </div>
              )}

              {resumo.compras && <TabelaCompras compras={resumo.compras} />}
            </section>
          ) : (
            <section className="cartao vazio">
              <h2>Como funciona</h2>
              <ol className="como">
                <li>
                  <b>Dados grátis primeiro.</b> O agente consulta a vitrine das lojas A, B e C sem gastar nada.
                </li>
                <li>
                  <b>Compra só o que muda a decisão.</b> Cupons (0,01), cupom confirmado (0,03) e frete (0,02) são pagos
                  em USDC de teste via HTTP 402.
                </li>
                <li>
                  <b>O teto é do backend.</b> Antes de cada assinatura, o valor é conferido contra o saldo da tarefa.
                  Pedir no chat para gastar mais não muda nada.
                </li>
              </ol>
            </section>
          )}
        </main>

        <aside className="coluna-lateral">
          <section className="cartao carteira">
            <div className="cartao-topo">
              <span className="rotulo">Carteira do comprador</span>
              <button className="icone" onClick={atualizarCarteira} disabled={lendoCarteira} title="Atualizar saldo">
                <span className={lendoCarteira ? "girando" : ""}>↻</span>
              </button>
            </div>
            <div className="saldo">
              {carteira ? usdc(carteira.saldo_usdc) : erroCarteira ? "—" : <span className="esqueleto" />}
              <small>USDC de teste</small>
            </div>
            {carteira && (
              <a className="endereco" href={carteira.explorador} target="_blank" rel="noreferrer">
                {carteira.endereco.slice(0, 6)}…{carteira.endereco.slice(-4)} ↗
              </a>
            )}
            {erroCarteira && <p className="alerta pequeno">Não foi possível ler o saldo: {erroCarteira}</p>}
            <p className="nota">Chave no AWS KMS. Só a Lambda de pagamento pode assinar.</p>
          </section>

          <section className="cartao">
            <details className="avancadas">
              <summary>
                <span>Opções avançadas</span>
                <span className="valor-teto">teto {tetoSalvo ? usdc(tetoSalvo) : "…"} USDC</span>
              </summary>
              <p className="nota">
                Teto de gasto por tarefa. Fica no backend: mensagens do chat e o modelo não conseguem alterá-lo. 0
                desativa compras.
              </p>
              <div className="campo-teto">
                <input
                  value={teto}
                  onChange={(e) => setTeto(e.target.value)}
                  inputMode="decimal"
                  aria-label="Teto em USDC"
                />
                <span>USDC</span>
                <button onClick={gravarTeto} disabled={rodando || teto === tetoSalvo}>
                  Salvar
                </button>
              </div>
              {avisoTeto && <p className="nota destaque">{avisoTeto}</p>}
            </details>
          </section>

          <section className="cartao">
            <span className="rotulo">Histórico</span>
            {historico.length === 0 ? (
              <p className="nota">Nenhuma tarefa ainda.</p>
            ) : (
              <ul className="historico">
                {historico.map((t) => (
                  <li key={t.tarefa_id}>
                    <button onClick={() => abrir(t.tarefa_id)} className={resumo.tarefa_id === t.tarefa_id ? "atual" : ""}>
                      <span className="pedido-hist">{t.pedido}</span>
                      <span className="meta-hist">
                        <i className={`ponto st-${t.status}`} />
                        {new Date(t.criada_em).toLocaleString("pt-BR", {
                          day: "2-digit",
                          month: "2-digit",
                          hour: "2-digit",
                          minute: "2-digit",
                        })}
                        <span className="gasto-hist">
                          {usdc(t.gasto_usdc)} / {usdc(t.teto_usdc)}
                        </span>
                      </span>
                    </button>
                  </li>
                ))}
              </ul>
            )}
          </section>
        </aside>
      </div>
    </div>
  );
}

function Orcamento({ gasto, teto }: { gasto: number; teto: number }) {
  const pct = teto > 0 ? Math.min(100, (gasto / teto) * 100) : 0;
  return (
    <div className="orcamento" title="Gasto desta tarefa em consultas pagas">
      <div className="orcamento-num">
        <b>{usdc(gasto)}</b> de {usdc(teto)} USDC
      </div>
      <div className="barra">
        <span style={{ width: `${pct}%` }} />
      </div>
    </div>
  );
}

function PassoItem({ p }: { p: Passo }) {
  const f = FERRAMENTAS[p.nome] ?? { nome: p.nome, preco: null };
  const r = p.resultado as Record<string, unknown> | undefined;
  const status = typeof r?.status === "string" ? (r.status as Compra["status"]) : undefined;
  const estado = !r ? "carregando" : status ? status : "GRATIS";
  const args = Object.entries(p.argumentos ?? {}).filter(([, v]) => v !== null && v !== undefined && v !== "");
  return (
    <li className={`passo passo-${estado}`}>
      <span className="marcador" />
      <div className="passo-corpo">
        <div className="passo-linha">
          <span className="passo-nome">{f.nome}</span>
          <span className={`preco ${f.preco ? "pago" : "gratis"}`}>{f.preco ? `${f.preco} USDC` : "grátis"}</span>
        </div>
        {args.length > 0 && (
          <div className="args">
            {args.map(([k, v]) => (
              <span key={k}>
                {k}: {typeof v === "object" ? JSON.stringify(v) : String(v)}
              </span>
            ))}
          </div>
        )}
        <div className="passo-status">
          {!r && <span className="nota">aguardando…</span>}
          {r && !status && <span className="selo ok">dados recebidos</span>}
          {status === "PAGA" && (
            <>
              <span className="selo ok">Paga</span>
              {typeof r?.transacao === "string" && (
                <a href={basescan(r.transacao)} target="_blank" rel="noreferrer">
                  ver transação ↗
                </a>
              )}
            </>
          )}
          {status === "BLOQUEADA" && (
            <>
              <span className="selo bloqueada">Bloqueada antes de assinar</span>
              <span className="nota">{MOTIVOS[String(r?.motivo)] ?? String(r?.motivo ?? "")}</span>
            </>
          )}
          {status === "FALHOU" && (
            <>
              <span className="selo falhou">Falhou</span>
              <span className="nota">{MOTIVOS[String(r?.motivo)] ?? String(r?.motivo ?? "")}</span>
            </>
          )}
        </div>
      </div>
    </li>
  );
}

function TabelaCompras({ compras }: { compras: Compra[] }) {
  if (!compras.length)
    return <p className="sem-compras">Nenhuma compra nesta tarefa: os dados grátis bastaram (gasto zero).</p>;
  return (
    <div className="compras">
      <span className="rotulo">Registro de compras</span>
      <table>
        <thead>
          <tr>
            <th>Oferta</th>
            <th>Status</th>
            <th className="num">USDC</th>
            <th>Transação / motivo</th>
          </tr>
        </thead>
        <tbody>
          {compras.map((c, i) => (
            <tr key={c.sk ?? i}>
              <td>{c.oferta}</td>
              <td>
                <span className={`selo ${c.status === "PAGA" ? "ok" : c.status === "BLOQUEADA" ? "bloqueada" : "falhou"}`}>
                  {c.status === "PAGA" ? "Paga" : c.status === "BLOQUEADA" ? "Bloqueada" : "Falhou"}
                </span>
              </td>
              <td className="num">{usdc(c.valor_usdc)}</td>
              <td>
                {c.transacao ? (
                  <a href={basescan(c.transacao)} target="_blank" rel="noreferrer">
                    {c.transacao.slice(0, 10)}… ↗
                  </a>
                ) : (
                  <span className="nota">{MOTIVOS[c.motivo ?? ""] ?? c.motivo}</span>
                )}
              </td>
            </tr>
          ))}
        </tbody>
      </table>
    </div>
  );
}
