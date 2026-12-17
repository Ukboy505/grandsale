import {CONFIG} from "./config.js";
import {initRead,contract,saleToken,saleDecimals,saleSymbol,getPaymentTokens,inventory,saleState,toUnits,readWeb3} from "./contract.js";
import {wallet,connectWallet,verifyOwner,bindWalletEvents,resetWallet,paymentBalance,allowance} from "./wallet.js";
import {quote,purchase,approvePayment} from "./purchases.js";
import {loadAnalytics} from "./analytics.js";
import {renderSalesChart} from "./charts.js";
import {renderActivity,short,txLink} from "./activity.js";
import {populateAdmin,bindAdmin} from "./admin.js";

let tokens=[],selected=null,analytics=null,refreshTimer=null,ownerCheckSeq=0;
const $=id=>document.getElementById(id);
function toast(msg,error=false){const n=document.createElement("div");n.className="toast"+(error?" error":"");n.textContent=msg;$("toast-region").append(n);setTimeout(()=>n.remove(),5000)}
function showNotice(msg){$("notice").textContent=msg;$("notice").classList.remove("hidden")}
function clearNotice(){$("notice").classList.add("hidden")}
function showView(name){if(name==="admin"&&!wallet.isOwner)name="user";document.querySelectorAll(".view").forEach(v=>v.classList.add("hidden"));$("view-"+name).classList.remove("hidden");document.querySelectorAll(".nav-link").forEach(b=>b.classList.toggle("active",b.dataset.view===name));$("page-title").textContent=({user:"Buy tokens",overview:"Sale overview",admin:"Admin workspace"})[name]}
function setOwnerNav(){const visible=wallet.isOwner;$("wallet-button").textContent=wallet.account?short(wallet.account):"Connect wallet";document.querySelector(".admin-nav").classList.toggle("hidden",!visible);if(!visible&&document.querySelector(".nav-link.active")?.dataset.view==="admin")showView("user")}
async function checkOwnerRace(){
 const seq=++ownerCheckSeq;const account=wallet.account,chain=wallet.chainId;
 const result=await verifyOwner();
 if(seq!==ownerCheckSeq||account!==wallet.account||chain!==wallet.chainId)return false;
 setOwnerNav();return result;
}
async function refreshSale(){
 const [state,bal]=await Promise.all([saleState(),inventory()]);
 $("sale-status").textContent=state.paused?"Sale paused":"Sale active";$("sale-status").classList.toggle("paused",state.paused);
 $("sale-state").textContent=state.paused?"Paused":"Active";
 $("inventory").textContent=`${toUnits(bal,saleDecimals)} ${saleSymbol}`;$("overview-inventory").textContent=`${toUnits(bal,saleDecimals)} ${saleSymbol}`;
 $("contract-short").textContent=short(CONFIG.contract);$("token-short").textContent=short(await contract.methods.token().call());
}
async function refreshPaymentTokens(){
 tokens=await getPaymentTokens();const sel=$("payment-token");
 sel.innerHTML=tokens.map((t,i)=>`<option value="${t.address}">${t.symbol} · ${t.name}</option>`).join("");
 selected=tokens[0]||null;
 if(!selected){sel.innerHTML='<option>No accepted payment token found</option>';return}
 await updatePaymentState();
}
async function updatePaymentState(){
 if(!selected)return;
 const address=$("payment-token").value||selected.address;selected=tokens.find(t=>t.address.toLowerCase()===address.toLowerCase())||selected;
 $("pay-symbol").textContent=selected.symbol;
 if(wallet.account){
  const bal=await paymentBalance(selected);const display=toUnits(bal,selected.decimals);
  $("payment-balance").textContent=`Balance: ${Number(display).toLocaleString(undefined,{maximumFractionDigits:5})} ${selected.symbol}`;
  $("max-balance").textContent=`Available: ${Number(display).toLocaleString(undefined,{maximumFractionDigits:5})}`;
  $("max-button").dataset.max=display;
  $("amount-slider").max=String(Math.max(1,Number(display)*1000));$("slider-max-label").textContent=`${Number(display).toLocaleString(undefined,{maximumFractionDigits:4})} ${selected.symbol}`;
  const allowanceValue=await allowance(selected);
  const amount=$("pay-amount").value;
  if(allowanceValue!==null&&amount){try{const q=await quote(amount,selected);$("allowance-row").classList.toggle("hidden",BigInt(allowanceValue)>=BigInt(q.paymentRaw))}catch{$("allowance-row").classList.add("hidden")}}else $("allowance-row").classList.add("hidden");
 }else{$("payment-balance").textContent="Connect wallet";$("max-balance").textContent=""}
 await updateEstimate();
}
async function updateEstimate(){
 const amount=$("pay-amount").value;
 if(!selected||!amount){$("estimated-output").textContent=`— ${saleSymbol}`;$("buy-button").disabled=true;$("buy-button").textContent="Enter an amount";return}
 try{
  const q=await quote(amount,selected);$("estimated-output").textContent=`${Number(q.output).toLocaleString(undefined,{maximumFractionDigits:5})} ${saleSymbol}`;
  $("buy-button").disabled=!wallet.account||Number(amount)<=0;$("buy-button").textContent="Buy TEST tokens";
 }catch(e){$("estimated-output").textContent="Invalid amount";$("buy-button").disabled=true;$("buy-button").textContent="Check amount"}
}
async function connect(){
 try{await connectWallet();clearNotice();$("wallet-prompt").classList.add("hidden");$("purchase-form").classList.remove("hidden");await checkOwnerRace();await updatePaymentState();toast("Wallet connected.");}
 catch(e){toast(e.message||"Wallet connection failed.",true)}
}
async function walletChanged(){
 ownerCheckSeq++;resetWallet();$("wallet-prompt").classList.remove("hidden");$("purchase-form").classList.add("hidden");setOwnerNav();
 if(wallet.chainId!==CONFIG.chainId)showNotice("Switch to Polygon Amoy (Chain ID 80002) to use the sale contract.");
 else{clearNotice();if(wallet.account){try{await connect()}catch{}}}
}
async function refreshAnalytics(){
 try{
  analytics=await loadAnalytics();
  $("total-purchases").textContent=analytics.purchaseCount.toLocaleString();
  $("total-distributed").textContent=`${Number(toUnits(analytics.sold,saleDecimals)).toLocaleString(undefined,{maximumFractionDigits:3})} ${saleSymbol}`;
  $("unique-buyers").textContent=analytics.buyers.length?new Set(analytics.parsed.map(x=>x.buyer)).size.toLocaleString():"0";
  renderSalesChart(analytics.daily,saleDecimals,saleSymbol);
  $("payment-usage").innerHTML='<div class="empty-state">Payment-token attribution is not available from TokenPurchased logs alone. Inspect transaction input and native value for each purchase.</div>';
  $("top-buyers").innerHTML=analytics.buyers.map(([a,v],i)=>`<div class="table-row"><span>${i+1}. ${short(a)}</span><b>${Number(toUnits(v,saleDecimals)).toLocaleString(undefined,{maximumFractionDigits:3})} ${saleSymbol}</b></div>`).join("")||'<div class="empty-state">No purchases indexed yet.</div>';
  const ev=analytics.parsed.slice(-15).reverse().map(x=>({tx:x.tx,title:"Token purchased",detail:`${short(x.buyer)} · ${Number(toUnits(x.amount,saleDecimals)).toLocaleString(undefined,{maximumFractionDigits:3})} ${saleSymbol}`}));
  renderActivity("public-activity",ev,"No confirmed purchases found.");
 }catch(e){console.error(e);$("public-activity").innerHTML=`<div class="empty-state">Analytics unavailable: ${e.message}</div>`}
}
async function refreshAdmin(){
 if(!wallet.isOwner)return;
 await populateAdmin(tokens);
 const logs=await readWeb3.eth.getPastLogs({fromBlock:"earliest",toBlock:"latest",address:CONFIG.contract});
 renderActivity("admin-events",logs.slice(-20).reverse().map(x=>({tx:x.transactionHash,title:"Contract event",detail:`Block ${x.blockNumber}`})),"No contract events found.");
}
async function buy(){
 try{
  const amount=$("pay-amount").value;const q=await quote(amount,selected);
  if(!confirm(`Purchase estimate: ${q.output} ${saleSymbol}\nPayment: ${amount} ${selected.symbol}\nContinue to wallet?`))return;
  $("buy-button").disabled=true;$("buy-button").textContent="Confirm in wallet…";
  const receipt=await purchase(amount,selected);toast("Purchase confirmed on-chain.");$("pay-amount").value="";$("amount-slider").value=0;await updatePaymentState();await refreshSale();await refreshAnalytics();
  renderActivity("user-activity",[{tx:receipt.transactionHash,title:"Purchase submitted",detail:`${amount} ${selected.symbol}`}]);
 }catch(e){toast(e.message||"Purchase failed.",true)}finally{$("buy-button").disabled=false;await updateEstimate()}
}
async function approveCurrent(){
 try{const amount=$("pay-amount").value;if(!amount)throw new Error("Enter the amount you want to spend first.");$("approve-button").disabled=true;await approvePayment(selected,amount);toast("Token approval confirmed.");await updatePaymentState()}catch(e){toast(e.message||"Approval failed.",true)}finally{$("approve-button").disabled=false}
}
function bindUI(){
 document.querySelectorAll(".nav-link").forEach(b=>b.addEventListener("click",()=>showView(b.dataset.view)));
 $("wallet-button").addEventListener("click",()=>wallet.account?toast("Disconnecting clears this dApp session only; it does not revoke wallet-site permissions."):connect());
 $("connect-inline").addEventListener("click",connect);
 $("payment-token").addEventListener("change",updatePaymentState);
 $("pay-amount").addEventListener("input",async()=>{const v=Number($("pay-amount").value);$("amount-slider").value=String(Math.min(Number($("amount-slider").max),Math.max(0,v*1000)));await updatePaymentState()});
 $("amount-slider").addEventListener("input",async()=>{const v=Number($("amount-slider").value)/1000;$("pay-amount").value=v?String(v):"";await updatePaymentState()});
 $("max-button").addEventListener("click",()=>{$("pay-amount").value=$("max-button").dataset.max||"";updatePaymentState()});
 $("buy-button").addEventListener("click",buy);$("approve-button").addEventListener("click",approveCurrent);
 $("refresh-analytics").addEventListener("click",refreshAnalytics);$("refresh-activity").addEventListener("click",async()=>{if(wallet.account)await refreshPaymentTokens()});
 $("refresh-admin-events").addEventListener("click",refreshAdmin);
 bindAdmin(refreshAdmin);
}
async function boot(){
 bindUI();$("contract-link").href=`${CONFIG.explorer}/address/${CONFIG.contract}`;$("contract-link").textContent="View contract on Polygonscan ↗";
 try{await initRead();await refreshSale();await refreshPaymentTokens();await refreshAnalytics();}
 catch(e){showNotice(`Unable to initialize the sale interface: ${e.message}`);console.error(e)}
 bindWalletEvents(walletChanged);
 if(window.ethereum){
  try{const accts=await window.ethereum.request({method:"eth_accounts"});if(accts.length){wallet.account=accts[0];wallet.chainId=Number(await window.ethereum.request({method:"eth_chainId"}));if(wallet.chainId===CONFIG.chainId)await connect();else showNotice("Switch to Polygon Amoy to connect to this sale.")}}catch{}
 }
 refreshTimer=setInterval(async()=>{try{await refreshSale();await refreshAnalytics();if(wallet.account)await updatePaymentState()}catch(e){console.warn(e)}},CONFIG.pollMs);
 window.addEventListener("grand-sale-refresh",async()=>{await refreshSale();await refreshPaymentTokens()});
}
boot();