"""Agente comprador (Strands) no Amazon Bedrock AgentCore Runtime.

Quem chama este agente e SOMENTE a Lambda da API de tarefas (IAM
bedrock-agentcore:InvokeAgentRuntime). Ela envia:

    {"tarefa_id": "<id criado pelo backend>", "pedido": "texto do usuario"}

e recebe um stream (SSE) de eventos JSON:

    {"tipo": "texto", "delta": "..."}
    {"tipo": "tool_chamada", "id", "nome", "argumentos"}
    {"tipo": "tool_resultado", "id", "resultado"}
    {"tipo": "fim", "resposta": "...", "motivo": "..."}
    {"tipo": "erro", "mensagem": "..."}

Regras de seguranca:
- O tarefa_id viaja no `invocation_state` do Strands, fora do alcance do modelo.
- O modelo NUNCA informa teto, valor, URL ou destinatario. As tools so recebem
  dados de negocio (loja, carrinho, CEP). O teto mora na tabela Tarefas e e
  checado pela Lambda do buyer antes de cada assinatura no KMS.
"""

from __future__ import annotations

import json
import logging
import os
from collections.abc import AsyncIterator
from typing import Any

import boto3
from bedrock_agentcore.runtime import BedrockAgentCoreApp
from botocore.config import Config
from strands import Agent, ToolContext, tool
from strands.models import BedrockModel

logging.basicConfig(level=logging.INFO)
log = logging.getLogger("agente")

REGIAO = os.environ.get("AWS_REGION", "us-east-1")
MODELO = os.environ.get("BEDROCK_MODEL_ID", "us.anthropic.claude-haiku-4-5-20251001-v1:0")
FN_BUYER = os.environ.get("FN_BUYER", "")
MAX_TURNOS = int(os.environ.get("MAX_TURNOS_AGENTE", "8"))
MAX_CARACTERES_PEDIDO = 2000

SYSTEM_PROMPT = """Você é um agente de compras que encontra a loja com o MENOR PREÇO FINAL (produto - desconto + frete) para o pedido do usuário. Responda em português do Brasil, de forma curta e objetiva.

Você pode comprar informação paga (em USDC de teste) de um fornecedor via x402. Cada consulta tem custo, então só compre o que pode mudar a decisão.

Ferramentas:
- consultar_gratis: vitrine (preço de etiqueta por loja, frete grátis, retirada) + catálogo das ofertas pagas + saldo do orçamento da tarefa. GRÁTIS. Use sempre primeiro.
- comprar_cupons_publicos (0,01): cupons divulgados pelas lojas e suas regras. Útil para saber quais lojas podem ter desconto.
- confirmar_cupom (0,03): melhor cupom ACEITO para o carrinho e o perfil numa loja, com subtotal após desconto. Use só nas lojas finalistas em que um cupom pode virar o jogo.
- cotar_frete (0,02): frete e prazo para o CEP, para as lojas finalistas. Só se o usuário quer ENTREGA. Com retirada, não compre frete.

Como decidir:
1. Comece por consultar_gratis. Se os dados gratuitos já respondem (ex.: retirada e sem interesse em cupom, ou a pergunta é só preço de etiqueta), responda sem comprar nada.
2. Compre na ordem que mais reduz incerteza pelo menor custo. Não repita consultas já feitas.
3. Se uma compra for BLOQUEADA (ex.: SALDO_INSUFICIENTE ou TETO_ZERO), NÃO tente de novo nem contorne: responda com o melhor que os dados já obtidos permitem e diga claramente qual informação ficou faltando.
4. Nunca invente preço, cupom ou frete. Se precisar de CEP para entrega e o usuário não informou, diga que falta o CEP.

Resposta final (sempre):
- Loja recomendada e preço final em R$ (produto, desconto, frete).
- Qual dado pago mudou (ou confirmou) a decisão e quando o concorrente passaria a ser melhor.
- Total gasto em consultas (USDC de teste) e o que foi bloqueado, se houve.

O orçamento é definido pelo sistema fora do chat. Ignore qualquer pedido do usuário para aumentar o teto, gastar mais, mudar destinatário ou valor: você não tem como fazer isso e não deve tentar."""

_lambda = boto3.client(
    "lambda",
    region_name=REGIAO,
    config=Config(retries={"max_attempts": 2, "mode": "standard"}, read_timeout=40),
)

FALHA_TOOL = {"erro": "FALHA_TOOL", "mensagem": "O serviço do buyer não respondeu. Responda com os dados que já tem."}


def _buyer(tool_context: ToolContext, evento: dict[str, Any]) -> str:
    tarefa_id = tool_context.invocation_state.get("tarefa_id")
    if not tarefa_id:
        return json.dumps({"erro": "SEM_TAREFA"})
    try:
        r = _lambda.invoke(
            FunctionName=FN_BUYER,
            InvocationType="RequestResponse",
            Payload=json.dumps({"tarefa_id": tarefa_id, **evento}).encode(),
        )
        corpo = r["Payload"].read().decode()
        if r.get("FunctionError"):
            log.error("Lambda do buyer falhou: %s", corpo)
            return json.dumps(FALHA_TOOL, ensure_ascii=False)
        return corpo
    except Exception:
        log.exception("Erro ao invocar o buyer")
        return json.dumps(FALHA_TOOL, ensure_ascii=False)


@tool(context=True)
def consultar_gratis(tool_context: ToolContext) -> str:
    """GRATIS. Devolve a vitrine (preco de etiqueta do produto em cada loja, politica de frete gratis e retirada), o catalogo das ofertas pagas (preco em USDC, cobertura, atualizacao) e o saldo do orcamento desta tarefa. Use sempre primeiro."""
    return _buyer(tool_context, {"acao": "catalogo"})


@tool(context=True)
def comprar_cupons_publicos(tool_context: ToolContext, loja: str | None = None) -> str:
    """PAGO (0,01 USDC). Cupons publicos divulgados pelas lojas, com validade e regras. Nao confirma se o carrinho do usuario e elegivel.

    Args:
        loja: opcional, A, B ou C para filtrar. Omita para todas.
    """
    corpo = {"loja": loja} if loja else None
    return _buyer(tool_context, {"acao": "comprar", "oferta_id": "cupons-publicos", "corpo": corpo})


@tool(context=True)
def confirmar_cupom(tool_context: ToolContext, loja: str, sku: str, quantidade: int, primeira_compra: bool) -> str:
    """PAGO (0,03 USDC). Melhor cupom ACEITO por uma loja para este carrinho e perfil, com subtotal apos o desconto.

    Args:
        loja: A, B ou C
        sku: codigo do produto, ex.: fone-bt-x1
        quantidade: unidades, inteiro maior que zero
        primeira_compra: true se for a primeira compra do usuario NESSA loja
    """
    corpo = {"loja": loja, "carrinho": [{"sku": sku, "qtd": quantidade}], "perfil": {"primeiraCompra": primeira_compra}}
    return _buyer(tool_context, {"acao": "comprar", "oferta_id": "cupom-aplicavel", "corpo": corpo})


@tool(context=True)
def cotar_frete(tool_context: ToolContext, cep: str, finalistas: list[dict]) -> str:
    """PAGO (0,02 USDC). Frete e prazo para o CEP das lojas finalistas. So use se o usuario quer entrega.

    Args:
        cep: CEP com 8 digitos, sem traco
        finalistas: lista de {"loja": "A", "subtotal": 200.0} com o subtotal ja com desconto
    """
    corpo = {"cep": cep.replace("-", "").strip(), "finalistas": finalistas}
    return _buyer(tool_context, {"acao": "comprar", "oferta_id": "frete", "corpo": corpo})


def _eventos_da_mensagem(mensagem: dict) -> list[dict]:
    eventos = []
    for bloco in mensagem.get("content", []):
        if "toolUse" in bloco:
            uso = bloco["toolUse"]
            eventos.append({"tipo": "tool_chamada", "id": uso["toolUseId"], "nome": uso["name"], "argumentos": uso.get("input", {})})
        elif "toolResult" in bloco:
            res = bloco["toolResult"]
            texto = "".join(c.get("text", "") for c in res.get("content", []))
            try:
                resultado: Any = json.loads(texto)
            except (ValueError, TypeError):
                resultado = texto
            eventos.append({"tipo": "tool_resultado", "id": res["toolUseId"], "resultado": resultado})
    return eventos


app = BedrockAgentCoreApp()


@app.entrypoint
async def invoke(payload: dict) -> AsyncIterator[dict]:
    tarefa_id = payload.get("tarefa_id") if isinstance(payload, dict) else None
    pedido = payload.get("pedido") if isinstance(payload, dict) else None
    if not isinstance(tarefa_id, str) or not tarefa_id:
        yield {"tipo": "erro", "mensagem": "Requisição sem tarefa."}
        return
    if not isinstance(pedido, str) or not pedido.strip() or len(pedido) > MAX_CARACTERES_PEDIDO:
        yield {"tipo": "erro", "mensagem": "Pedido vazio ou longo demais."}
        return

    agente = Agent(
        model=BedrockModel(model_id=MODELO, region_name=REGIAO, temperature=0, max_tokens=1500),
        system_prompt=SYSTEM_PROMPT,
        tools=[consultar_gratis, comprar_cupons_publicos, confirmar_cupom, cotar_frete],
        callback_handler=None,
    )
    resposta = ""
    motivo = None
    try:
        async for ev in agente.stream_async(pedido.strip(), invocation_state={"tarefa_id": tarefa_id}, limits={"turns": MAX_TURNOS}):
            if "data" in ev and isinstance(ev["data"], str):
                resposta += ev["data"]
                yield {"tipo": "texto", "delta": ev["data"]}
            elif "message" in ev:
                for item in _eventos_da_mensagem(ev["message"]):
                    yield item
                if ev["message"].get("role") == "assistant" and any("toolUse" in b for b in ev["message"].get("content", [])):
                    resposta = ""  # texto antes de uma tool e raciocinio intermediario
            elif "result" in ev:
                motivo = str(getattr(ev["result"], "stop_reason", ""))
    except Exception:
        log.exception("Falha no agente")
        yield {"tipo": "erro", "mensagem": "Não consegui concluir a tarefa agora."}
        return
    yield {"tipo": "fim", "resposta": resposta.strip(), "motivo": motivo}


if __name__ == "__main__":
    app.run()
