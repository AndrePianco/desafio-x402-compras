import { GetPublicKeyCommand, KMSClient } from "@aws-sdk/client-kms";
import { createPublicClient, erc20Abi, formatUnits, http, type Hex } from "viem";
import { publicKeyToAddress } from "viem/accounts";
import { baseSepolia } from "viem/chains";

/**
 * Saldo da carteira do BUYER, so leitura:
 * - endereco derivado da chave publica no KMS (kms:GetPublicKey; esta Lambda
 *   NAO tem kms:Sign, que e exclusivo da role de pagamento);
 * - saldo de USDC lido direto na Base Sepolia (balanceOf).
 */
const USDC = "0x036CbD53842c5426634e7929541eC2318f3dCF7e" as const;
const kms = new KMSClient({});
const rede = createPublicClient({ chain: baseSepolia, transport: http(process.env.RPC_URL || undefined) });
let endereco: `0x${string}` | undefined;

export async function lerCarteira(keyId: string) {
  if (!endereco) {
    const pub = await kms.send(new GetPublicKeyCommand({ KeyId: keyId }));
    endereco = publicKeyToAddress(`0x${Buffer.from(pub.PublicKey!.slice(-65)).toString("hex")}` as Hex);
  }
  const saldo = await rede.readContract({ address: USDC, abi: erc20Abi, functionName: "balanceOf", args: [endereco] });
  return {
    endereco,
    rede: "Base Sepolia (eip155:84532)",
    ativo: USDC,
    saldo_usdc: formatUnits(saldo, 6),
    explorador: `https://sepolia.basescan.org/address/${endereco}`,
    lido_em: new Date().toISOString(),
  };
}
