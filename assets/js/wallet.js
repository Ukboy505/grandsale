import {CONFIG,ABI,isNativePaymentAddress} from "./config.js";
import {tokenContract,contract} from "./contract.js";
import {sendWalletTransaction,isWalletTransactionPending} from "./transactions.js";
export const wallet={web3:null,account:null,chainId:null,isOwner:false};
let listenersBound=false, deferredWalletEvent=null;
export function chainLabel(id){const names={1:"Ethereum Mainnet",5:"Goerli",10:"Optimism",56:"BNB Smart Chain",137:"Polygon",80001:"Polygon Mumbai",80002:"Polygon Amoy",8453:"Base",42161:"Arbitrum One",11155111:"Sepolia"};return names[Number(id)]||`Unsupported network · Chain ${id??"—"}`}
export async function connectWallet(){
 if(!window.ethereum)throw new Error("MetaMask or a compatible wallet was not detected. Install or enable your wallet, then reload this page.");
 let accounts;
 try{accounts=await window.ethereum.request({method:"eth_requestAccounts"})}
 catch(error){if(/extension context invalidated|context invalidated/i.test(error?.message||""))throw new Error("The wallet extension context expired. Reload this dApp tab, unlock MetaMask, then connect again.");throw error}
 if(!accounts?.length)throw new Error("No wallet account was returned.");
 wallet.account=accounts[0];wallet.chainId=Number(await window.ethereum.request({method:"eth_chainId"}));wallet.web3=new Web3(window.ethereum);wallet.isOwner=false;return wallet.account;
}
export async function changeWallet(){
 if(!window.ethereum)throw new Error("No injected wallet was found.");
 // MetaMask owns account selection. Re-requesting eth_accounts permission opens
 // its account chooser; the dApp must never attempt to select or derive accounts.
 try{await window.ethereum.request({method:"wallet_requestPermissions",params:[{eth_accounts:{}}]})}
 catch(error){if(error.code!==-32601)throw error;await window.ethereum.request({method:"eth_requestAccounts"})}
 const accounts=await window.ethereum.request({method:"eth_accounts"});if(!accounts?.length)throw new Error("No wallet account was selected. Choose an account in your wallet and retry.");
 wallet.account=accounts[0];wallet.chainId=Number(await window.ethereum.request({method:"eth_chainId"}));wallet.web3=new Web3(window.ethereum);wallet.isOwner=false;return wallet.account;
}
export async function addSaleNetwork(){
 if(!window.ethereum)throw new Error("Install or enable a compatible wallet before adding Polygon Amoy.");
 await window.ethereum.request({method:"wallet_addEthereumChain",params:[{chainId:CONFIG.chainHex,chainName:CONFIG.chainName,nativeCurrency:{name:"POL",symbol:"POL",decimals:CONFIG.nativeDecimals},rpcUrls:CONFIG.rpcs||[CONFIG.rpc],blockExplorerUrls:[CONFIG.explorer]}]});
 return true;
}
export async function switchToSaleNetwork(){
 if(!window.ethereum)throw new Error("Connect a compatible wallet first.");
 try{await window.ethereum.request({method:"wallet_switchEthereumChain",params:[{chainId:CONFIG.chainHex}]})}
 catch(error){
  if(error.code!==4902)throw error;
  await addSaleNetwork();
  // Adding a chain does not guarantee that the wallet switched to it.
  await window.ethereum.request({method:"wallet_switchEthereumChain",params:[{chainId:CONFIG.chainHex}]});
 }
 const actual=Number(await window.ethereum.request({method:"eth_chainId"}));
 if(actual!==CONFIG.chainId)throw new Error(`Your wallet is still connected to chain ${actual}. Please select Polygon Amoy and retry.`);
 wallet.chainId=actual;wallet.web3=new Web3(window.ethereum);return true;
}
export async function verifyOwner(){
 if(!wallet.account||wallet.chainId!==CONFIG.chainId||!wallet.web3){wallet.isOwner=false;return false}
 try{
  const reader=new wallet.web3.eth.Contract(ABI,CONFIG.contract);
  const owner=await reader.methods.owner().call({from:wallet.account});
  if(!owner||!/^0x[a-fA-F0-9]{40}$/.test(String(owner)))throw new Error("The sale contract returned an invalid owner address.");
  wallet.isOwner=String(owner).toLowerCase()===wallet.account.toLowerCase();
  return wallet.isOwner;
 }catch(error){console.warn("Owner status could not be verified through the connected wallet provider.",error);wallet.isOwner=false;return false}
}

export function resetWallet(){wallet.account=null;wallet.chainId=null;wallet.isOwner=false;wallet.web3=null}
export function bindWalletEvents(onChange){
 if(!window.ethereum||typeof window.ethereum.on!=="function"||listenersBound)return;
 listenersBound=true;
 window.ethereum.on("accountsChanged",async accounts=>{
  try{
   if(isWalletTransactionPending()){deferredWalletEvent={type:"account",accounts};return}
   if(!accounts?.length)resetWallet();
   else{wallet.account=accounts[0];wallet.chainId=Number(await window.ethereum.request({method:"eth_chainId"}));wallet.web3=new Web3(window.ethereum);wallet.isOwner=false}
   await onChange("account");
  }catch(error){console.warn("Wallet account change could not be processed.",error)}
 });
 window.ethereum.on("chainChanged",async id=>{
  try{
   if(isWalletTransactionPending()){deferredWalletEvent={type:"chain",id};return}
   wallet.chainId=Number(id);wallet.web3=new Web3(window.ethereum);wallet.isOwner=false;await onChange("chain")
  }catch(error){console.warn("Wallet network change could not be processed.",error)}
 });
}
export async function paymentBalance(token){
 if(!wallet.account)throw new Error("Connect your wallet to view balances.");
 if(wallet.chainId!==CONFIG.chainId)throw new Error(`Switch your wallet to ${CONFIG.chainName} to view this balance.`);
 if(!wallet.web3)throw new Error("The connected wallet provider is not ready.");
 if(isNativePaymentAddress(token.address))return wallet.web3.eth.getBalance(wallet.account);
 return tokenContract(token.address,wallet.web3).methods.balanceOf(wallet.account).call();
}
export async function allowance(token){
 if(isNativePaymentAddress(token.address))return null;
 if(!wallet.account||wallet.chainId!==CONFIG.chainId)throw new Error("Connect to Polygon Amoy to check token approval.");
 if(!wallet.web3)throw new Error("The connected wallet provider is not ready.");
 return tokenContract(token.address,wallet.web3).methods.allowance(wallet.account,CONFIG.contract).call();
}
export async function approve(token,amount){
 if(isNativePaymentAddress(token.address))throw new Error("Native POL does not require ERC-20 approval.");
 if(!wallet.account||wallet.chainId!==CONFIG.chainId||!wallet.web3)throw new Error("Connect your wallet to Polygon Amoy before approving tokens.");
 const instance=tokenContract(token.address,wallet.web3),method=instance.methods.approve(CONFIG.contract,amount.toString());
 return sendWalletTransaction(method,{from:wallet.account,to:token.address,web3:wallet.web3,expectedChainId:wallet.chainId});
}

window.addEventListener("grand-sale-wallet-transaction",async event=>{
 if(event.detail?.pending||!deferredWalletEvent)return;
 const pending=deferredWalletEvent;deferredWalletEvent=null;
 try{
  if(pending.type==="account"){
   const accounts=pending.accounts;
   if(!accounts?.length)resetWallet();
   else{wallet.account=accounts[0];wallet.chainId=Number(await window.ethereum.request({method:"eth_chainId"}));wallet.web3=new Web3(window.ethereum);wallet.isOwner=false}
  }else{
   wallet.chainId=Number(pending.id);wallet.web3=new Web3(window.ethereum);wallet.isOwner=false;
  }
  window.dispatchEvent(new CustomEvent("grand-sale-wallet-deferred-change",{detail:{type:pending.type}}));
 }catch(error){console.warn("Deferred wallet change could not be processed.",error)}
});
