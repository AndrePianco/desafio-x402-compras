# Instruções para agentes de código

Desafio **Agentic Payments com x402**, trilha **Compras** ("Qual loja oferece o menor preço final?").
Monorepo npm (workspaces) + agente Python. Tudo na AWS `us-east-1`, rede de teste **Base Sepolia**.

## Mapa

| Pasta | O quê |
|---|---|
| `seller/` | API x402 v2 (Express → Lambda). 3 rotas pagas + `/ofertas` e `/vitrine` grátis. Dados fictícios em `dados.ts`. |
| `buyer/` | Orçamento (`orcamento.ts`, `orcamento-dynamo.ts`), autorizador, fluxo x402 (`comprador.ts`), signer KMS e a Lambda de pagamento (`lambda-tool.ts`). |
| `agent/` | Agente Strands (Python) no Bedrock AgentCore Runtime. Tools só invocam a Lambda do buyer. |
| `api/` | Lambdas atrás do API Gateway com Cognito: `POST /tarefas` (stream), `GET /tarefas[/{id}]`, `GET/PUT /config`. |
| `frontend/` | React + Vite + Amplify Authenticator (sem cadastro). |
| `infra/` | CDK. Deploy **manual**. |
| `scripts/` | CLI: primeira compra, tarefa via API, endereço do buyer, config do frontend. |

## Invariantes de segurança (não quebre)

1. **O teto é só do backend.** Ele nasce em `PUT /config` (Opções avançadas / CLI) e é copiado para a tarefa em `POST /tarefas`. Nunca aceite teto, valor, URL ou destinatário vindos do corpo da tarefa, do chat ou de argumentos do modelo.
2. **Validar antes de assinar.** `Autorizador.autorizar` (rede 84532, USDC `0x036C…CF7e`, `payTo` na allowlist, valor ≤ preço do catálogo do backend, saldo = teto − gasto − reservas) roda **antes** de `kms:Sign`. Bloqueio = nenhuma assinatura.
3. **Chave privada fora de tudo.** A carteira é uma chave KMS `ECC_SECG_P256K1`; a política da chave nega `kms:Sign` a qualquer principal que não seja a role da Lambda de pagamento. Nunca adicione chave privada em env, arquivo, Git, prompt ou log (os testes usam chave efêmera gerada em memória).
4. **Cognito em toda rota do agente** (access token, com escopo). O seller fica público, sem login.
5. **Sem deploy por CI.** Workflows só fazem lint, testes, build e synth.

## Comandos

```bash
npm ci                 # dependências
npm run typecheck      # todos os workspaces TS
npm test               # vitest (inclui x402 ponta a ponta com facilitador falso)
npm run build          # frontend
cd agent && py -m uv sync && py -m uv run ruff check .
npm run synth          # CDK (empacota o agente com uv, sem Docker)
```

## Convenções

- Código e mensagens em português, sem acento em identificadores.
- Valores de USDC em **unidades atômicas (6 casas)**; `bigint` no buyer, `number` no DynamoDB.
- Commits e títulos de PR em Conventional Commits (`feat(buyer): ...`).
- Toda mudança em `buyer/` ou `infra/lib/buyer.ts` precisa de teste cobrindo o caminho bloqueado.
