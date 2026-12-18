/**
 * Shared wallet transaction pipeline. Gas is estimated against the injected
 * wallet provider when available. A transient RPC transport failure does not
 * block MetaMask: the transaction is submitted without a gas override so the
 * wallet can perform its own estimation and show its normal confirmation UI.
 */
import { CONFIG } from "./config.js";

function isTransientRpcError(error) {
  const status = Number(error?.status || error?.statusCode || error?.response?.status || 0);
  if ([408, 425, 429].includes(status) || status >= 500) return true;
  const message = [error?.message, error?.cause?.message, error?.data?.message]
    .filter(Boolean).join(" ").toLowerCase();
  return /timeout|timed out|aborted|network error|failed to fetch|fetch failed|connection reset|socket hang up|gateway|temporarily unavailable|\b(408|429|5\d\d)\b/.test(message);
}

function explainEstimateError(error) {
  const reason = error?.reason || error?.data?.message || error?.cause?.message || error?.message || "Unknown gas-estimation error";
  const data = error?.data?.data || error?.data || error?.cause?.data;
  const detail = typeof data === "string" && data !== "0x" ? ` Revert data: ${data}` : "";
  return `${reason}.${detail}`;
}

export async function estimateWalletTransaction(method, options = {}) {
  const { web3, expectedChainId = CONFIG.chainId, ...tx } = options;
  const from = tx.from;
  if (!from) throw new Error("The connected wallet address is unavailable.");
  if (!web3) throw new Error("The connected wallet transaction provider is unavailable.");
  if (Number(expectedChainId) !== CONFIG.chainId) throw new Error(`Wallet network state is not ${CONFIG.chainName}. Switch networks before retrying.`);
  try {
    const chainId = Number(await web3.eth.getChainId());
    if (chainId !== CONFIG.chainId) throw new Error(`Wallet network changed to chain ${chainId}. Switch back to ${CONFIG.chainName} before retrying.`);
  } catch (error) {
    if (!isTransientRpcError(error)) throw error;
    // The app has already checked the selected wallet network. If this
    // redundant chain read times out, continue and let the injected wallet
    // validate the chain when the transaction is submitted.
    console.warn("Wallet chain verification RPC timed out; continuing to wallet-side validation.", error?.message || error);
  }
  let estimate;
  try {
    estimate = BigInt(await method.estimateGas({ ...tx, from }));
  } catch (error) {
    if (isTransientRpcError(error)) {
      console.warn("RPC gas estimation timed out; handing gas estimation to the connected wallet.", error?.message || error);
      return { gas: null, walletEstimate: true, feeWei: null };
    }
    throw new Error(`Gas estimation failed; no transaction was submitted. ${explainEstimateError(error)}`);
  }
  if (estimate <= 0n) throw new Error("The wallet returned an invalid gas estimate. No transaction was submitted.");
  const gas = (estimate * 120n + 99n) / 100n;
  return { gas: gas.toString(), walletEstimate: false, feeWei: null };
}

export async function sendWalletTransaction(method, options = {}) {
  const { web3, expectedChainId = CONFIG.chainId, ...tx } = options;
  const from = tx.from;
  const estimate = await estimateWalletTransaction(method, { ...tx, from, web3, expectedChainId });
  const prepared = { ...tx, from };
  // If RPC estimation timed out, omit gas entirely. MetaMask then estimates
  // from the exact transaction and presents its native confirmation screen.
  if (estimate.gas) prepared.gas = estimate.gas;
  try {
    const receipt = await method.send(prepared);
    if (!receipt || !receipt.transactionHash) throw new Error("The wallet did not return a transaction receipt.");
    if (receipt.status === false || receipt.status === "0x0" || receipt.status === 0) {
      throw new Error(`Transaction ${receipt.transactionHash} was mined but reverted.`);
    }
    return receipt;
  } catch (error) {
    if (error?.code === 4001 || /user rejected|user denied|rejected the request/i.test(error?.message || "")) {
      const rejected = new Error("You rejected the transaction in your wallet.");
      rejected.code = error.code;
      throw rejected;
    }
    const reason = error?.cause?.message || error?.data?.message || error?.reason || error?.message || "Unknown wallet error";
    throw new Error(`Wallet transaction was not confirmed. ${reason}`);
  }
}
