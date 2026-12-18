/**
 * Wallet-native transaction pipeline.
 *
 * Do not pre-estimate gas or override fee fields here. The connected wallet
 * must simulate the exact request it will sign and choose its own gas/fee
 * parameters. This mirrors the working legacy dApp's .send({ from }) flow,
 * while retaining chain checks, receipt validation, and transaction-hash
 * recovery when receipt polling fails after broadcast.
 */
import { CONFIG } from "./config.js";

function isTransientRpcError(error) {
  const status = Number(error?.status || error?.statusCode || error?.response?.status || 0);
  if ([408, 425, 429].includes(status) || status >= 500) return true;
  const code = Number(error?.code);
  if ([-32005, -32603].includes(code)) return true;
  const message = [error?.message, error?.cause?.message, error?.data?.message]
    .filter(Boolean).join(" ").toLowerCase();
  return /timeout|timed out|aborted|network error|failed to fetch|fetch failed|connection reset|socket hang up|gateway|temporarily unavailable|rate.?limit|\b(408|429|5\d\d)\b/.test(message);
}

function attachTransactionDetails(error, hash) {
  const original = error instanceof Error ? error : new Error(String(error || "Unknown wallet error"));
  const transactionHash = hash || original.transactionHash || original.receipt?.transactionHash || null;
  const reason = original?.cause?.message || original?.data?.message || original?.reason || original?.message || "Unknown wallet error";
  const wrapped = new Error(transactionHash
    ? `Transaction ${transactionHash} was submitted, but confirmation could not be verified. ${reason}`
    : reason);
  wrapped.name = original.name || "TransactionError";
  wrapped.code = original.code;
  wrapped.cause = original;
  wrapped.transactionHash = transactionHash;
  wrapped.submitted = !!transactionHash;
  wrapped.explorerUrl = transactionHash ? `${CONFIG.explorer}/tx/${transactionHash}` : null;
  return wrapped;
}

/**
 * Retained as a compatibility export for callers that need transaction
 * readiness information. Gas is intentionally delegated to the wallet.
 */
export async function estimateWalletTransaction(method, options = {}) {
  const { web3, expectedChainId = CONFIG.chainId, ...tx } = options;
  if (!tx.from) throw new Error("The connected wallet address is unavailable.");
  if (!web3) throw new Error("The connected wallet transaction provider is unavailable.");
  if (Number(expectedChainId) !== CONFIG.chainId) {
    throw new Error(`Wallet network state is not ${CONFIG.chainName}. Switch networks before retrying.`);
  }
  try {
    const chainId = Number(await web3.eth.getChainId());
    if (chainId !== CONFIG.chainId) {
      throw new Error(`Wallet network changed to chain ${chainId}. Switch back to ${CONFIG.chainName} before retrying.`);
    }
  } catch (error) {
    if (!isTransientRpcError(error)) throw error;
    console.warn("Wallet chain read is temporarily unavailable; the wallet will validate the active chain when signing.", error?.message || error);
  }
  return { gas: null, walletEstimate: true, feeWei: null };
}

export async function sendWalletTransaction(method, options = {}) {
  const { web3, expectedChainId = CONFIG.chainId, ...tx } = options;
  const from = tx.from;
  if (!from) throw new Error("The connected wallet address is unavailable.");
  if (!web3) throw new Error("The connected wallet transaction provider is unavailable.");
  if (Number(expectedChainId) !== CONFIG.chainId) {
    throw new Error(`Wallet network state is not ${CONFIG.chainName}. Switch networks before retrying.`);
  }

  // Verify the provider's live chain when possible. A transient RPC read
  // failure is not allowed to prevent the wallet from validating the request.
  try {
    const chainId = Number(await web3.eth.getChainId());
    if (chainId !== CONFIG.chainId) {
      throw new Error(`Wallet network changed to chain ${chainId}. Switch back to ${CONFIG.chainName} before retrying.`);
    }
  } catch (error) {
    if (!isTransientRpcError(error)) throw error;
    console.warn("Wallet chain read failed temporarily; delegating final chain validation to the wallet.", error?.message || error);
  }

  let transactionHash = null;
  let pending;
  try {
    // Intentionally omit gas, gasPrice, maxFeePerGas and
    // maxPriorityFeePerGas. MetaMask estimates and prices the exact request.
    pending = method.send({ ...tx, from });
    if (pending && typeof pending.on === "function") {
      pending.on("transactionHash", hash => { if (hash) transactionHash = hash; });
      pending.on("receipt", receipt => {
        if (receipt?.transactionHash) transactionHash = receipt.transactionHash;
      });
    }
    const receipt = await pending;
    transactionHash = receipt?.transactionHash || transactionHash;
    if (!receipt || !transactionHash) {
      throw attachTransactionDetails(new Error("The wallet did not return a transaction receipt or transaction hash."), transactionHash);
    }
    if (receipt.status === false || receipt.status === "0x0" || receipt.status === 0) {
      throw attachTransactionDetails(new Error(`Transaction ${transactionHash} was mined but reverted.`), transactionHash);
    }
    if (!receipt.transactionHash) receipt.transactionHash = transactionHash;
    return receipt;
  } catch (error) {
    const hash = transactionHash || error?.transactionHash || error?.receipt?.transactionHash || null;
    if (error?.code === 4001 || /user rejected|user denied|rejected the request/i.test(error?.message || "")) {
      const rejected = new Error("You rejected the transaction in your wallet.");
      rejected.name = "TransactionRejectedError";
      rejected.code = error.code;
      rejected.transactionHash = hash;
      rejected.submitted = !!hash;
      rejected.explorerUrl = hash ? `${CONFIG.explorer}/tx/${hash}` : null;
      throw rejected;
    }
    if (error?.transactionHash && error?.explorerUrl) throw error;
    throw attachTransactionDetails(error, hash);
  }
}
