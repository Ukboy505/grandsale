import {contract,tokenContract,readWeb3} from "./contract.js";
import {wallet} from "./wallet.js";
export async function adminCall(method,...args){if(!wallet.isOwner)throw new Error("Owner access is not verified.");return contract.methods[method](...args).send({from:wallet.account});}
export async function populateAdmin(tokens){
 const list=document.getElementById("admin-payment-list");
 list.innerHTML=tokens.map(t=>`<div class="admin-item"><span>${t.symbol} · ${t.name}</span><code>${t.address}</code></div>`).join("")||'<div class="empty-state">No recognized active payment tokens.</div>';
 for(const id of ["rate-token","reward-token"]){const s=document.getElementById(id);s.innerHTML=tokens.map(t=>`<option value="${t.address}">${t.symbol} · ${t.address.slice(0,8)}…</option>`).join("")}
 const [paused,min]=await Promise.all([contract.methods.paused().call(),contract.methods.minBuyToReward().call()]);
 document.getElementById("admin-paused").textContent=paused?"Sale is paused":"Sale is active";
 document.getElementById("pause-button").classList.toggle("hidden",paused);
 document.getElementById("unpause-button").classList.toggle("hidden",!paused);
 document.getElementById("min-buy").placeholder=`Current raw value: ${min}`;
}
export function bindAdmin(refresh){
 const bind=(id,method,args)=>document.getElementById(id).addEventListener("click",async()=>{
  try{const values=args();if(!values)return;await adminCall(method,...values);window.dispatchEvent(new Event("grand-sale-refresh"));alert("Transaction confirmed.");await refresh()}catch(e){alert(e.message||"Transaction failed")}
 });
 bind("pause-button","pause",()=>[]);bind("unpause-button","unpause",()=>[]);
 bind("add-payment","addPaymentToken",()=>[document.getElementById("new-payment").value.trim()]);
 bind("set-rate","setRate",()=>[document.getElementById("rate-token").value,document.getElementById("rate-value").value.trim()]);
 bind("set-min-buy","setMinBuyToReward",()=>[document.getElementById("min-buy").value.trim()]);
 bind("remove-min-buy","removeMinBuyToReward",()=>[]);
 bind("set-reward","setReward",()=>[document.getElementById("reward-token").value,document.getElementById("reward-value").value]);
 bind("remove-reward","removeReward",()=>[document.getElementById("reward-token").value]);
 bind("withdraw-button","withdraw",()=>[document.getElementById("withdraw-token").value.trim(),document.getElementById("withdraw-amount").value.trim()]);
}