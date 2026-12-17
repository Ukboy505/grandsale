import {CONFIG} from "./config.js";
import {contract,tokenContract,readWeb3,saleTokenAddress,saleDecimals,saleSymbol,toUnits,fromUnits,writeContract} from "./contract.js";
import {wallet,paymentBalance} from "./wallet.js";
import {friendlyRateToRaw,rawRateToFriendly} from "./purchases.js";
export async function adminCall(method,...args){if(!wallet.isOwner)throw new Error("Owner access is not verified.");return writeContract(wallet.web3).methods[method](...args).send({from:wallet.account})}
function option(value,label){const o=document.createElement("option");o.value=value;o.textContent=label;return o}
export async function populateAdmin(tokens){
 const list=document.getElementById("admin-payment-list");
 list.innerHTML=tokens.map(t=>`<div class="admin-item"><span>${t.symbol} · ${t.name}</span><code>${t.address}</code></div>`).join("")||'<div class="empty-state">No accepted payment tokens found.</div>';
 const selects={"rate-token":tokens,"reward-token":tokens,"remove-payment-token":tokens};
 for(const [id,items] of Object.entries(selects)){const s=document.getElementById(id),prior=s.value;s.replaceChildren(option("","Select payment token"));for(const t of items)s.append(option(t.address,`${t.symbol} · ${t.name}`));if(items.some(t=>t.address.toLowerCase()===prior.toLowerCase()))s.value=prior;}
 const [paused,min]=await Promise.all([contract.methods.paused().call(),contract.methods.minBuyToReward().call()]);
 document.getElementById("admin-paused").textContent=paused?"Sale is paused":"Sale is active";
 document.getElementById("pause-button").classList.toggle("hidden",paused);document.getElementById("unpause-button").classList.toggle("hidden",!paused);
 document.getElementById("min-buy-hint").textContent=`Current minimum: ${Number(toUnits(min,saleDecimals)).toLocaleString()} ${saleSymbol}`;
 await updateRateHint(tokens);updateRewardHint(tokens);
 await populateWithdraw(tokens);
}
async function updateRateHint(tokens){const address=document.getElementById("rate-token").value;const t=tokens.find(x=>x.address.toLowerCase()===address.toLowerCase());if(!t){document.getElementById("rate-current").textContent="Choose a payment token to view its current rate.";return}const friendly=rawRateToFriendly(t.rate,t.decimals,saleDecimals);document.getElementById("rate-current").textContent=`Current rate: ${friendly} ${saleSymbol} per 1 ${t.symbol}`;document.getElementById("rate-value").value=friendly}
function updateRewardHint(tokens){const address=document.getElementById("reward-token").value;const t=tokens.find(x=>x.address.toLowerCase()===address.toLowerCase());document.getElementById("reward-current").textContent=t?`Current reward: ${t.reward||0}%`:"Choose a payment token to view its reward.";if(t)document.getElementById("reward-value").value=String(t.reward||0)}
async function populateWithdraw(tokens){
 const select=document.getElementById("withdraw-token"),prior=select.value;select.replaceChildren(option("","Select asset to withdraw"));
 const assets=[{address:CONFIG.native,symbol:"POL",name:"Polygon native token",decimals:18},...tokens.filter(t=>t.address.toLowerCase()!==CONFIG.native.toLowerCase()),{address:saleTokenAddress,symbol:saleSymbol,name:"Sale token",decimals:saleDecimals}];
 const seen=new Set();
 for(const a of assets){const k=a.address.toLowerCase();if(seen.has(k))continue;seen.add(k);try{const bal=k===CONFIG.native.toLowerCase()?await readWeb3.eth.getBalance(CONFIG.contract):await tokenContract(a.address).methods.balanceOf(CONFIG.contract).call();if(BigInt(bal)>0n)select.append(option(a.address,`${a.symbol} · ${Number(toUnits(bal,a.decimals)).toLocaleString(undefined,{maximumFractionDigits:5})} available`))}catch(e){console.warn("Unable to read treasury balance",a.address,e)}}
 if([...select.options].some(o=>o.value.toLowerCase()===prior.toLowerCase()))select.value=prior;
}
export function bindAdmin(refresh,tokensGetter){
 const bind=(id,method,args,after)=>document.getElementById(id).addEventListener("click",async()=>{try{const values=await args();if(!values)return;await adminCall(method,...values);if(after)await after();window.dispatchEvent(new Event("grand-sale-refresh"));alert("Transaction confirmed.");await refresh()}catch(e){alert(e.message||"Transaction failed")}});
 bind("pause-button","pause",()=>[]);bind("unpause-button","unpause",()=>[]);
 bind("add-payment","addPaymentToken",()=>{const a=document.getElementById("new-payment").value.trim();if(!Web3.utils.isAddress(a))throw new Error("Enter a valid ERC-20 token address.");return [a]},async()=>{const a=document.getElementById("new-payment").value.trim();try{const saved=JSON.parse(localStorage.getItem("grandsale.paymentTokens")||"[]");if(!saved.some(x=>x.toLowerCase()===a.toLowerCase()))saved.push(a);localStorage.setItem("grandsale.paymentTokens",JSON.stringify(saved))}catch{}});
 bind("remove-payment","removePaymentToken",()=>{const a=document.getElementById("remove-payment-token").value;if(!a)throw new Error("Select a payment token to remove.");return [a]});
 bind("set-rate","setRate",()=>{const address=document.getElementById("rate-token").value;const t=tokensGetter().find(x=>x.address.toLowerCase()===address.toLowerCase());if(!t)throw new Error("Select a payment token.");const value=document.getElementById("rate-value").value;return [address,friendlyRateToRaw(value,t.decimals,saleDecimals)]},async()=>{});
 bind("set-min-buy","setMinBuyToReward",()=>[fromUnits(document.getElementById("min-buy").value,saleDecimals).toString()]);
 bind("remove-min-buy","removeMinBuyToReward",()=>[]);
 bind("set-reward","setReward",()=>{const a=document.getElementById("reward-token").value,v=Number(document.getElementById("reward-value").value);if(!a)throw new Error("Select a payment token.");if(!Number.isInteger(v)||v<1||v>100)throw new Error("Reward must be a whole percentage from 1 to 100.");return [a,String(v)]});
 bind("remove-reward","removeReward",()=>{const a=document.getElementById("reward-token").value;if(!a)throw new Error("Select a payment token.");return [a]});
 bind("withdraw-button","withdraw",()=>{const a=document.getElementById("withdraw-token").value,v=document.getElementById("withdraw-amount").value;if(!a)throw new Error("Select an asset.");const asset=a.toLowerCase()===CONFIG.native.toLowerCase()?{decimals:18}:a.toLowerCase()===saleTokenAddress.toLowerCase()?{decimals:saleDecimals}:tokensGetter().find(t=>t.address.toLowerCase()===a.toLowerCase());if(!asset)throw new Error("Token metadata unavailable.");return [a,fromUnits(v,asset.decimals).toString()]},async()=>{});
 document.getElementById("rate-token").addEventListener("change",()=>updateRateHint(tokensGetter()));
 document.getElementById("reward-token").addEventListener("change",()=>updateRewardHint(tokensGetter()));
 document.getElementById("withdraw-token").addEventListener("change",()=>{document.getElementById("withdraw-amount").value=""});
}
