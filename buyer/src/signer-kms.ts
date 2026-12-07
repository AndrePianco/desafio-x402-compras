import { GetPublicKeyCommand, KMSClient, SignCommand } from "@aws-sdk/client-kms";
import { hashTypedData, recoverAddress, serializeSignature, type Hex } from "viem";
import { publicKeyToAddress } from "viem/accounts";
import type { Autorizador } from "./autorizador.js";

const N = 0xfffffffffffffffffffffffffffffffebaaedce6af48a03bbfd25e8cd0364141n; // ordem da curva secp256k1

/** Le um inteiro DER (ASN.1) e devolve [valor, proximo offset]. */
function derInt(buf: Uint8Array, off: number): [bigint, number] {
  if (buf[off] !== 0x02) throw new Error("DER invalido");
  const len = buf[off + 1];
  let v = 0n;
  for (let i = 0; i < len; i++) v = (v << 8n) | BigInt(buf[off + 2 + i]);
  return [v, off + 2 + len];
}

export function derParaRS(der: Uint8Array): { r: bigint; s: bigint } {
  if (der[0] !== 0x30) throw new Error("DER invalido");
  const [r, o] = derInt(der, 2);
  let [s] = derInt(der, o);
  if (s > N / 2n) s = N - s; // EIP-2: s baixo
  return { r, s };
}

/**
 * Conta viem apoiada em chave AWS KMS (ECC_SECG_P256K1, SIGN_VERIFY).
 * A chave privada nunca sai do KMS. `signTypedData` passa pelo Autorizador
 * ANTES de chamar kms:Sign.
 */
export async function criarSignerKms(kms: KMSClient, keyId: string, autorizador: Autorizador) {
  const pub = await kms.send(new GetPublicKeyCommand({ KeyId: keyId }));
  // SubjectPublicKeyInfo: os ultimos 65 bytes sao a chave nao comprimida (04 || X || Y)
  const raw = pub.PublicKey!.slice(-65);
  const hex = ("0x" + Buffer.from(raw).toString("hex")) as Hex;
  const address = publicKeyToAddress(hex);

  async function assinarDigest(digest: Hex): Promise<Hex> {
    const out = await kms.send(
      new SignCommand({
        KeyId: keyId,
        Message: Buffer.from(digest.slice(2), "hex"),
        MessageType: "DIGEST",
        SigningAlgorithm: "ECDSA_SHA_256",
      }),
    );
    const { r, s } = derParaRS(out.Signature!);
    for (const yParity of [0, 1] as const) {
      const sig = serializeSignature({ r: `0x${r.toString(16).padStart(64, "0")}`, s: `0x${s.toString(16).padStart(64, "0")}`, yParity });
      if ((await recoverAddress({ hash: digest, signature: sig })).toLowerCase() === address.toLowerCase()) return sig;
    }
    throw new Error("Nao foi possivel recuperar o endereco da assinatura KMS");
  }

  return {
    address,
    async signTypedData(td: { domain: Record<string, unknown>; types: Record<string, unknown>; primaryType: string; message: Record<string, unknown> }) {
      autorizador.autorizar(td); // lanca PagamentoBloqueado antes de qualquer chamada ao KMS
      return assinarDigest(hashTypedData(td as Parameters<typeof hashTypedData>[0]));
    },
  };
}
