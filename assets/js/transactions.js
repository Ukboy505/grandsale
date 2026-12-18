/**
 * Shared wallet transaction pipeline. Estimates gas against the injected wallet
 * provider, chooses legacy or EIP-1559 fee fields from the pending block, and
 * verifies the mined receipt. Estimation failures are never silently bypassed.
 */
import { CONFIG } from "./config.js";

async function feeFields(web3) {
  try {
    const pending = await web3.eth.getBlock("pending");
    if (pending?.baseFeePerGas !== undefined && pending?.baseFeePerGas !== null) {
      const base = BigInt(pending.baseFeePerGas);
      let priority = 0n;
      try {
        const provider = web3.currentProvider;
        const response = await provider.request({ method: "eth_maxPriorityFeePerGas" });
        if (response) priority = BigInt(response);
      } catch {
        // Leave fee selection to the wallet if the provider does not expose a
        // priority-fee quote. Do not invent a network-specific gas price.
      }
      if (priority > 0n) return {
        maxPriorityFeePerGas: priority.toString(),
        maxFeePerGas: (base * 2n + priority).toString()
      };
      return {};
    }
    const legacy = BigInt(await web3.eth.getGasPrice());
    return legacy > 0n ? { gasPrice: ((legacy * 115n + 99n) / 100n).toString() } : {};
  } catch (error) {
    console.warn("Network fee quote unavailable; leaving fee selection to the wallet.", error?.message || error);
    return {};
  }
}

export async function estimateWalletTransaction(method, options = {}) {
  const { web3, ...tx } = options;
  const from = tx.from;
  if (!from) throw new Error("The connected wallet address is unavailable.");
  if (!web3) throw new Error("The connected wallet transaction provider is unavailable.");
  const chainId = Number(await web3.eth.getChainId());
  if (chainId !== CONFIG.chainId) throw new Error(`Wallet network changed to chain ${chainId}. Switch back to ${CONFIG.chainName} before retrying.`);
  let estimate;
  try {
    // Simulate first so providers that return a generic estimateGas error can
    // still expose the contract's revert reason when eth_call includes it.
    await method.call({ ...tx, from });
  } catch (error) {
    const data = error?.data?.data || error?.data || error?.cause?.data;
    const reason = error?.reason || error?.data?.message || error?.cause?.message || error?.message || "Unknown contract simulation error";
    const detail = data && typeof data === "string" && data !== "0x" ? ` Revert data: ${data}` : " The RPC did not return a decoded Solidity revert reason.";
    throw new Error(`The contract rejected this transaction during preflight. Nothing was submitted. ${reason}.${detail}`);
  }
  try { estimate = BigInt(await method.estimateGas({ ...tx, from })); }
  catch (error) {
    const reason = error?.reason || error?.data?.message || error?.cause?.message || error?.message || "Unknown estimation error";
    const data = error?.data?.data || error?.data || error?.cause?.data;
    const detail = data && typeof data === "string" && data !== "0x" ? ` Revert data: ${data}` : " The RPC did not return a decoded Solidity revert reason.";
    throw new Error(`The wallet could not estimate this transaction's gas. No transaction was submitted. ${reason}.${detail}`);
  }
  if (estimate <= 0n) throw new Error("The wallet returned an invalid gas estimate. No transaction was submitted.");
  const gas = (estimate * 120n + 99n) / 100n;
  const fees = await feeFields(web3);
  const unitFee = fees.maxFeePerGas || fees.gasPrice || null;
  return { gas: gas.toString(), feeFields: fees, feeWei: unitFee ? (gas * BigInt(unitFee)).toString() : null };
}

export async function sendWalletTransaction(method, options = {}) {
  const { web3, ...tx } = options;
  const from = tx.from;
  const estimate = await estimateWalletTransaction(method, { ...tx, from, web3 });
  const prepared = { ...tx, from, gas: estimate.gas, ...estimate.feeFields };
  try {
    const receipt = await method.send(prepared);
    if (!receipt || !receipt.transactionHash) throw new Error("The wallet did not return a transaction receipt.");
    if (receipt.status === false || receipt.status === "0x0" || receipt.status === 0) {
      throw new Error(`Transaction ${receipt.transactionHash} was mined but reverted.`);
    }
    return receipt;
  } catch (error) {
    const reason = error?.cause?.message || error?.data?.message || error?.reason || error?.message || "Unknown wallet error";
    throw new Error(`Wallet transaction was not confirmed. ${reason}`);
  }
}
