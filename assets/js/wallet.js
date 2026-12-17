import {CONFIG} from "./config.js";
import {tokenContract,contract} from "./contract.js";
export const wallet={web3:null,account:null,chainId:null,isOwner:false};
export function chainLabel(id){const names={1:"Ethereum Mainnet",5:"Goerli",10:"Optimism",56:"BNB Smart Chain",137:"Polygon",80001:"Polygon Mumbai",80002:"Polygon Amoy",8453:"Base",42161:"Arbitrum One",11155111:"Sepolia"};return names[Number(id)]||`Unsupported network · Chain ${id??"—"}`}
export async function connectWallet(){
 if(!window.ethereum)throw new Error("MetaMask or a compatible injected wallet was not detected. Install or enable your wallet, then reload this page.");
 let accounts;
 try{accounts=await window.ethereum.request({method:"eth_requestAccounts"})}
 catch(error){if(/extension context invalidated|context invalidated/i.test(error?.message||""))throw new Error("The wallet extension context expired. Reload this dApp tab, unlock MetaMask, then connect again.");throw error}
 if(!accounts?.length)throw new Error("No wallet account was returned.");
 wallet.account=accounts[0];wallet.chainId=Number(await window.ethereum.request({method:"eth_chainId"}));wallet.web3=new Web3(window.ethereum);wallet.isOwner=false;return wallet.account;
}
export async function changeWallet(){
 if(!window.ethereum)throw new Error("No injected wallet was found.");
 try{await window.ethereum.request({method:"wallet_requestPermissions",params:[{eth_accounts:{}}]})}
 catch(e){if(e.code!==-32601)throw e;await window.ethereum.request({method:"eth_requestAccounts"})}
 const accounts=await window.ethereum.request({method:"eth_accounts"});if(!accounts?.length)throw new Error("No wallet account was selected.");
 wallet.account=accounts[0];wallet.chainId=Number(await window.ethereum.request({method:"eth_chainId"}));wallet.web3=new Web3(window.ethereum);wallet.isOwner=false;return wallet.account;
}
export async function switchToSaleNetwork(){
 if(!window.ethereum)throw new Error("Connect a compatible wallet first.");
 try{await window.ethereum.request({method:"wallet_switchEthereumChain",params:[{chainId:CONFIG.chainHex}]})}
 catch(e){if(e.code!==4902)throw e;await window.ethereum.request({method:"wallet_addEthereumChain",params:[{chainId:CONFIG.chainHex,chainName:CONFIG.chainName,nativeCurrency:{name:"POL",symbol:"POL",decimals:18},rpcUrls:CONFIG.rpcs||[CONFIG.rpc],blockExplorerUrls:[CONFIG.explorer]}]})}
 wallet.chainId=CONFIG.chainId;wallet.web3=new Web3(window.ethereum);return true;
}
export async function verifyOwner(){wallet.isOwner=false;if(!wallet.account||wallet.chainId!==CONFIG.chainId)return false;try{const owner=await contract.methods.owner().call();wallet.isOwner=owner.toLowerCase()===wallet.account.toLowerCase()}catch{wallet.isOwner=false}return wallet.isOwner}
export function resetWallet(){wallet.account=null;wallet.chainId=null;wallet.isOwner=false;wallet.web3=null}
export function bindWalletEvents(onChange){if(!window.ethereum)return;window.ethereum.on("accountsChanged",async a=>{if(!a?.length)resetWallet();else{wallet.account=a[0];wallet.chainId=Number(await window.ethereum.request({method:"eth_chainId"}));wallet.web3=new Web3(window.ethereum);wallet.isOwner=false}onChange("account")});window.ethereum.on("chainChanged",async id=>{wallet.chainId=Number(id);wallet.web3=new Web3(window.ethereum);wallet.isOwner=false;onChange("chain")})}
export async function paymentBalance(token){if(token.address.toLowerCase()===CONFIG.native.toLowerCase())return wallet.web3.eth.getBalance(wallet.account);return tokenContract(token.address,wallet.web3).methods.balanceOf(wallet.account).call()}
export async function allowance(token){if(token.address.toLowerCase()===CONFIG.native.toLowerCase())return null;return tokenContract(token.address,wallet.web3).methods.allowance(wallet.account,CONFIG.contract).call()}
export async function approve(token,amount){const t=tokenContract(token.address,wallet.web3);return t.methods.approve(CONFIG.contract,amount.toString()).send({from:wallet.account})}
