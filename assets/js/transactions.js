/** Submit the Web3 contract method through the connected wallet provider.
 * This deliberately mirrors the standalone dApp's method.send({from, gasPrice, value}).
 * No ABI re-encoding, raw eth_sendTransaction request, gas estimation, or gasLimit override.
 */
import { CONFIG } from "./config.js";

let transactionPending = false;
export function isWalletTransactionPending(){ return transactionPending; }

export async function estimateWalletTransaction(method, options = {}) {
  const { web3, expectedChainId = CONFIG.chainId, from } = options;
  if (!from) throw new Error("The connected wallet address is unavailable.");
  if (!web3) throw new Error("The connected wallet transaction provider is unavailable.");
  if (Number(expectedChainId) !== CONFIG.chainId) throw new Error(`Wallet network state is not ${CONFIG.chainName}.`);
  const chainId = Number(await web3.eth.getChainId());
  if (chainId !== CONFIG.chainId) throw new Error(`Wallet network changed to chain ${chainId}. Switch back to ${CONFIG.chainName}.`);
  return { gas: null, walletEstimate: true, feeWei: null };
}

export async function sendWalletTransaction(method, options = {}) {
  const { web3, expectedChainId = CONFIG.chainId, from, value } = options;
  if (!from) throw new Error("The connected wallet address is unavailable.");
  if (!web3) throw new Error("The connected wallet transaction provider is unavailable.");
  if (Number(expectedChainId) !== CONFIG.chainId) throw new Error(`Wallet network state is not ${CONFIG.chainName}.`);
  if (!method || typeof method.send !== "function") throw new Error("The contract transaction method is unavailable.");
  if (transactionPending) throw new Error("A wallet transaction is already awaiting a response. Complete or reject it in your wallet before retrying.");

  // Acquire the lock before any asynchronous RPC call. This prevents double-clicks
  // during fee retrieval as well as duplicate wallet prompts.
  transactionPending = true;
  window.dispatchEvent(new CustomEvent("grand-sale-wallet-transaction", {detail:{pending:true}}));
  try {
    const gasPrice = await web3.eth.getGasPrice();
    const txOptions = { from, gasPrice };
    if (value !== undefined && value !== null) txOptions.value = value;
    const receipt = await method.send(txOptions);
    if (!receipt?.transactionHash) throw new Error("The wallet did not return a transaction receipt.");
    if (receipt.status === false || receipt.status === "0x0" || receipt.status === 0) {
      const error = new Error(`Transaction ${receipt.transactionHash} was mined but reverted.`);
      error.transactionHash = receipt.transactionHash;
      error.submitted = true;
      error.explorerUrl = `${CONFIG.explorer}/tx/${receipt.transactionHash}`;
      throw error;
    }
    return receipt;
  } catch (error) {
    if (error?.code === 4001 || /user rejected|user denied|rejected the request/i.test(String(error?.message || ""))) {
      const rejected = new Error("You rejected the transaction in your wallet.");
      rejected.name = "TransactionRejectedError";
      rejected.code = error.code;
      throw rejected;
    }
    throw error;
  } finally {
    transactionPending = false;
    window.dispatchEvent(new CustomEvent("grand-sale-wallet-transaction", {detail:{pending:false}}));
  }
}
