import {CONFIG,ABI} from "./config.js";
import {readWeb3,tokenContract,contract} from "./contract.js";
export const wallet={web3:null,account:null,chainId:null,isOwner:false};
export async function connectWallet(){
 if(!window.ethereum)throw new Error("MetaMask or a compatible injected wallet was not detected. Install or enable your wallet, then reload this page.");
 let accounts;
 try{accounts=await window.ethereum.request({method:"eth_requestAccounts"});}
 catch(error){
  if(/extension context invalidated|context invalidated/i.test(error?.message||"")) throw new Error("The wallet extension was reloaded or its page context expired. Reload this dApp tab, unlock MetaMask, then connect again.");
  throw error;
 }
 if(!accounts?.length)throw new Error("No wallet account was returned.");
 wallet.account=accounts[0];wallet.chainId=Number(await window.ethereum.request({method:"eth_chainId"}));
 wallet.web3=new Web3(window.ethereum);
 await ensureNetwork();
 return wallet.account;
}
export async function ensureNetwork(){
 const current=await window.ethereum.request({method:"eth_chainId"});
 if(Number(current)!==CONFIG.chainId){
   try{await window.ethereum.request({method:"wallet_switchEthereumChain",params:[{chainId:CONFIG.chainHex}]})}
   catch(e){if(e.code!==4902)throw e;await window.ethereum.request({method:"wallet_addEthereumChain",params:[{chainId:CONFIG.chainHex,chainName:CONFIG.chainName,nativeCurrency:{name:"POL",symbol:"POL",decimals:18},rpcUrls:[CONFIG.rpc],blockExplorerUrls:[CONFIG.explorer]}]})}
 }
 wallet.chainId=CONFIG.chainId;
}
export async function verifyOwner(){
 wallet.isOwner=false;
 if(!wallet.account||wallet.chainId!==CONFIG.chainId)return false;
 try{
  const owner=await contract.methods.owner().call();
  wallet.isOwner=owner.toLowerCase()===wallet.account.toLowerCase();
 }catch{wallet.isOwner=false}
 return wallet.isOwner;
}
export function resetWallet(){wallet.account=null;wallet.chainId=null;wallet.isOwner=false;wallet.web3=null;}
export function bindWalletEvents(onChange){
 if(!window.ethereum)return;
 window.ethereum.on("accountsChanged",async a=>{if(!a?.length)resetWallet();else{wallet.account=a[0];wallet.chainId=Number(await window.ethereum.request({method:"eth_chainId"}));wallet.isOwner=false;}onChange("account")});
 window.ethereum.on("chainChanged",async id=>{wallet.chainId=Number(id);wallet.isOwner=false;onChange("chain")});
}
export async function paymentBalance(token){
 if(token.address===CONFIG.native)return await wallet.web3.eth.getBalance(wallet.account);
 return await tokenContract(token.address,wallet.web3).methods.balanceOf(wallet.account).call();
}
export async function allowance(token){
 if(token.address===CONFIG.native)return null;
 return await tokenContract(token.address,wallet.web3).methods.allowance(wallet.account,CONFIG.contract).call();
}
export async function approve(token,amount){
 const t=tokenContract(token.address,wallet.web3);
 return t.methods.approve(CONFIG.contract,amount.toString()).send({from:wallet.account});
}